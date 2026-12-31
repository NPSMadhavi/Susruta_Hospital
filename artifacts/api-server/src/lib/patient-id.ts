import { db, siteSettingsTable, patientsTable, type Patient } from "@workspace/db";
import { eq, sql, or, desc, and, inArray } from "drizzle-orm";

export function getNextPrefix(prefix: string): string | null {
  const chars = (prefix || "A").toUpperCase().trim().split("");
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] < "Z") {
      chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
      for (let j = i + 1; j < chars.length; j++) {
        chars[j] = "A";
      }
      return chars.join("");
    }
  }
  if (chars.length < 3) {
    return "A".repeat(chars.length + 1);
  }
  return null;
}

export function getMaxNumberForPrefix(prefix: string): number {
  if (prefix.length === 1) return 999;
  if (prefix.length === 2) return 99;
  return 9;
}

export function formatPatientCode(prefix: string, num: number): string {
  const padLength = prefix.length === 1 ? 3 : prefix.length === 2 ? 2 : 1;
  return `${prefix}${num.toString().padStart(padLength, "0")}`;
}

export function computeNextPatientId(prefix: string, currentNum: number): string {
  const p = (prefix || "A").toUpperCase().trim() || "A";
  const maxNum = getMaxNumberForPrefix(p);
  let nextNum = currentNum + 1;
  let nextPrefix: string | null = p;

  if (nextNum > maxNum) {
    nextPrefix = getNextPrefix(p);
    nextNum = 1;
  }

  if (!nextPrefix) {
    return "No next Patient ID";
  }

  return formatPatientCode(nextPrefix, nextNum);
}

export interface NewPatientInput {
  name: string;
  dateOfBirth?: string | null;
  age?: number | null;
  gender?: string | null;
  phone?: string | null;
  email?: string | null;
  country?: string | null;
  state?: string | null;
  city?: string | null;
  postalCode?: string | null;
  address?: string | null;
  passwordHash?: string | null;
  avatarUrl?: string | null;
  emailVerified?: boolean;
}

/**
 * Atomically allocates the next Patient ID and inserts the brand-new patient
 * inside the EXACT SAME database transaction with row-level locking (FOR UPDATE).
 * If insertion fails, the entire transaction rolls back and the counter is NOT consumed.
 */
export async function registerNewPatientWithNextId(
  patientData: NewPatientInput
): Promise<Patient> {
  return await db.transaction(async (tx) => {
    // 1. Lock the site_settings row with FOR UPDATE
    const rows = await tx.execute(
      sql`SELECT id, patient_id_prefix, patient_id_current_number FROM site_settings LIMIT 1 FOR UPDATE`
    );
    const settings = rows.rows[0] as any;
    if (!settings) {
      throw new Error("Site settings row not found. Please ensure initial settings exist.");
    }

    let prefix = (settings.patient_id_prefix || "A").toUpperCase().trim();
    let num = (parseInt(settings.patient_id_current_number, 10) || 0) + 1;
    let maxNum = getMaxNumberForPrefix(prefix);

    if (num > maxNum) {
      const nextP = getNextPrefix(prefix);
      if (!nextP) {
        throw new Error("Patient ID sequence limit reached (ZZZ9). No more Patient IDs can be generated.");
      }
      prefix = nextP;
      num = 1;
      maxNum = getMaxNumberForPrefix(prefix);
    }

    let patientCode = formatPatientCode(prefix, num);

    // Guard against collision with any pre-existing records (e.g. manually imported IDs)
    while (true) {
      const existingCode = await tx.execute(
        sql`SELECT id FROM patients WHERE patient_code = ${patientCode} LIMIT 1`
      );
      if (existingCode.rows.length === 0) {
        break;
      }
      num++;
      if (num > maxNum) {
        const nextP = getNextPrefix(prefix);
        if (!nextP) {
          throw new Error("Patient ID sequence limit reached (ZZZ9). No more Patient IDs can be generated.");
        }
        prefix = nextP;
        num = 1;
        maxNum = getMaxNumberForPrefix(prefix);
      }
      patientCode = formatPatientCode(prefix, num);
    }

    // 2. Insert NEW patient with the allocated Patient ID
    const [patient] = await tx
      .insert(patientsTable)
      .values({
        name: patientData.name.trim(),
        dateOfBirth: patientData.dateOfBirth ?? null,
        age: patientData.age ?? null,
        gender: patientData.gender ? patientData.gender.trim() : null,
        phone: patientData.phone ? patientData.phone.trim() : null,
        email: patientData.email ? patientData.email.trim().toLowerCase() : null,
        country: patientData.country ? patientData.country.trim() : null,
        state: patientData.state ? patientData.state.trim() : null,
        city: patientData.city ? patientData.city.trim() : null,
        postalCode: patientData.postalCode ? patientData.postalCode.trim() : null,
        address: patientData.address ? patientData.address.trim() : null,
        passwordHash: patientData.passwordHash ?? null,
        avatarUrl: patientData.avatarUrl ?? null,
        emailVerified: patientData.emailVerified ?? false,
        patientCode,
      })
      .returning();

    // 3. Update the counter to record the newly assigned number
    await tx.execute(
      sql`UPDATE site_settings SET patient_id_prefix = ${prefix}, patient_id_current_number = ${num}, updated_at = NOW() WHERE id = ${settings.id}`
    );

    return patient;
  });
}

/**
 * Searches for an existing registered patient by 10-digit phone number or email.
 */
export async function findExistingPatientByPhoneOrEmail(
  phone?: string | null,
  email?: string | null
): Promise<Patient | null> {
  const conditions = [];

  if (phone) {
    const cleanDigits = phone.replace(/\D/g, "").slice(-10);
    if (cleanDigits.length === 10) {
      conditions.push(
        sql`regexp_replace(${patientsTable.phone}, '\\D', '', 'g') LIKE '%' || ${cleanDigits}`
      );
    }
  }

  if (email && email.trim()) {
    const cleanEmail = email.trim().toLowerCase();
    conditions.push(sql`lower(${patientsTable.email}) = ${cleanEmail}`);
  }

  if (conditions.length === 0) return null;

  const [existing] = await db
    .select()
    .from(patientsTable)
    .where(and(eq(patientsTable.deleteColumn, 0), or(...conditions)))
    .limit(1);

  return existing ?? null;
}

/**
 * Batch-resolves existing active patients by 10-digit phone number or lowercased email
 * in a single query, avoiding N+1 lookups in appointment list endpoints.
 */
export async function batchFindPatientsByPhoneOrEmail(
  lookups: Array<{ phone?: string | null; email?: string | null }>
): Promise<{ byPhone: Map<string, Patient>; byEmail: Map<string, Patient> }> {
  const byPhone = new Map<string, Patient>();
  const byEmail = new Map<string, Patient>();

  const phones = new Set<string>();
  const emails = new Set<string>();

  for (const item of lookups) {
    if (item.phone) {
      const cleanDigits = item.phone.replace(/\D/g, "").slice(-10);
      if (cleanDigits.length === 10) phones.add(cleanDigits);
    }
    if (item.email && item.email.trim()) {
      emails.add(item.email.trim().toLowerCase());
    }
  }

  const conditions = [];
  if (phones.size > 0) {
    conditions.push(
      inArray(sql`right(regexp_replace(${patientsTable.phone}, '\\D', '', 'g'), 10)`, Array.from(phones))
    );
  }
  if (emails.size > 0) {
    conditions.push(
      inArray(sql`lower(${patientsTable.email})`, Array.from(emails))
    );
  }

  if (conditions.length === 0) return { byPhone, byEmail };

  const matched = await db
    .select()
    .from(patientsTable)
    .where(and(eq(patientsTable.deleteColumn, 0), or(...conditions)));

  for (const p of matched) {
    if (p.phone) {
      const digits = p.phone.replace(/\D/g, "").slice(-10);
      if (digits.length === 10 && !byPhone.has(digits)) {
        byPhone.set(digits, p);
      }
    }
    if (p.email && p.email.trim()) {
      const lower = p.email.trim().toLowerCase();
      if (!byEmail.has(lower)) {
        byEmail.set(lower, p);
      }
    }
  }

  return { byPhone, byEmail };
}

/**
 * Server-side patient search by Patient ID (patientCode), Phone Number, or Full Name.
 */
export async function searchPatients(query: string): Promise<Patient[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const cleanDigits = trimmed.replace(/\D/g, "");
  const conditions = [];

  // Match Patient Code (e.g. P0234, A001 - case insensitive)
  conditions.push(sql`lower(${patientsTable.patientCode}) = ${trimmed.toLowerCase()}`);

  // Match Phone number if numbers are entered (at least 4 digits)
  if (cleanDigits.length >= 4) {
    conditions.push(
      sql`regexp_replace(${patientsTable.phone}, '\\D', '', 'g') LIKE '%' || ${cleanDigits} || '%'`
    );
  }

  // Match Full Name (case insensitive, partial match)
  conditions.push(sql`lower(${patientsTable.name}) LIKE '%' || ${trimmed.toLowerCase()} || '%'`);

  const results = await db
    .select()
    .from(patientsTable)
    .where(and(eq(patientsTable.deleteColumn, 0), or(...conditions)))
    .orderBy(desc(patientsTable.createdAt))
    .limit(25);

  return results;
}

/**
 * Finds an existing patient or registers a new patient.
 * If the patient already exists: updates any changed details and returns existing patient without touching counter.
 * If brand-new: allocates next Patient ID and updates counter in the same transaction.
 */
export async function findOrRegisterPatient({
  name,
  phone,
  email,
  age,
  gender,
  address,
}: {
  name: string;
  phone: string;
  email?: string | null;
  age?: number | null;
  gender?: string | null;
  address?: string | null;
}): Promise<{ patient: Patient; isNew: boolean }> {
  const existing = await findExistingPatientByPhoneOrEmail(phone, email);
  if (existing) {
    const updates: Record<string, any> = {};
    if (name && name.trim() !== existing.name) updates.name = name.trim();
    if (phone && phone.startsWith("+91") && (!existing.phone || !existing.phone.startsWith("+"))) updates.phone = phone;
    if (email && email.trim() && !existing.email) updates.email = email.trim().toLowerCase();
    if (age !== undefined && age !== existing.age) updates.age = age;
    if (gender !== undefined && gender !== existing.gender) updates.gender = gender ? gender.trim() : null;
    if (address !== undefined && address !== null && address.trim() !== "" && address.trim() !== existing.address) {
      updates.address = address.trim();
    }

    if (Object.keys(updates).length > 0) {
      await db.update(patientsTable).set(updates).where(eq(patientsTable.id, existing.id));
      Object.assign(existing, updates);
    }

    if (!existing.patientCode) {
      // Legacy record missing patient code: assign one atomically
      const allocated = await registerNewPatientWithNextId({
        name: existing.name,
        phone: existing.phone,
        email: existing.email,
        age: existing.age,
        gender: existing.gender,
        address: existing.address,
        emailVerified: existing.emailVerified,
      });
      return { patient: allocated, isNew: false };
    }
    return { patient: existing, isNew: false };
  }

  // Brand-new patient: allocate next Patient ID and increment counter
  const newPatient = await registerNewPatientWithNextId({
    name,
    phone,
    email: email ?? null,
    age: age ?? null,
    gender: gender ?? null,
    address: address ?? null,
    emailVerified: false,
  });

  return { patient: newPatient, isNew: true };
}

/**
 * Validates a requested manual counter setting in Admin Settings.
 * Ensures that the Next Patient ID calculated from the requested setting
 * does NOT collide with any existing patient record.
 */
export async function validateManualCounterSetting(
  prefix: string,
  currentNum: number
): Promise<{ valid: boolean; error?: string; nextCode: string }> {
  const p = (prefix || "A").toUpperCase().trim();
  const maxNum = getMaxNumberForPrefix(p);

  if (currentNum < 0 || isNaN(currentNum)) {
    return {
      valid: false,
      error: "Current Number must be a valid non-negative integer.",
      nextCode: "",
    };
  }

  if (currentNum > maxNum) {
    return {
      valid: false,
      error: `Current Number cannot exceed ${maxNum} for prefix ${p}.`,
      nextCode: "",
    };
  }

  const nextCode = computeNextPatientId(p, currentNum);

  if (nextCode === "No next Patient ID") {
    return { valid: true, nextCode };
  }

  const [collision] = await db
    .select({ id: patientsTable.id, name: patientsTable.name, patientCode: patientsTable.patientCode })
    .from(patientsTable)
    .where(eq(patientsTable.patientCode, nextCode))
    .limit(1);

  if (collision) {
    return {
      valid: false,
      error: `Next Patient ID "${nextCode}" is already assigned to patient "${collision.name}". Please choose a different counter number to prevent duplicate IDs.`,
      nextCode,
    };
  }

  return { valid: true, nextCode };
}