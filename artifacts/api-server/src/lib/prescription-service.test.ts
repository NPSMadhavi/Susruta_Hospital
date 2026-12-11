import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  getUploadsDirs,
  saveDigitalPreviewPrescriptionPdf,
  isDigitalPreviewPdf,
  invalidateCachedPrescriptionPdf,
  findExistingFile,
} from "./prescription-service";

test("saveDigitalPreviewPrescriptionPdf stores digital-preview metadata and invalidateCachedPrescriptionPdf removes it", () => {
  const rxId = 999991;
  const apptId = 999992;
  const type = "offline" as const;
  const samplePdf = Buffer.from("%PDF-1.4\n%test-preview-pdf\n");

  // Clean up beforehand
  invalidateCachedPrescriptionPdf({ rxId, type, appointmentId: apptId });

  saveDigitalPreviewPrescriptionPdf({
    rxId,
    type,
    appointmentId: apptId,
    buffer: samplePdf,
  });

  const rxFile = findExistingFile(`prescription-${rxId}.pdf`);
  const apptFile = findExistingFile(`prescription-appt-${type}-${apptId}.pdf`);

  assert.ok(rxFile, "prescription-<rxId>.pdf should exist");
  assert.ok(apptFile, "prescription-appt-<type>-<id>.pdf should exist");
  assert.equal(isDigitalPreviewPdf(rxFile!), true);
  assert.equal(isDigitalPreviewPdf(apptFile!), true);
  assert.deepEqual(fs.readFileSync(rxFile!), samplePdf);

  // Invalidate and verify removal across all upload dirs
  invalidateCachedPrescriptionPdf({ rxId, type, appointmentId: apptId });

  for (const dir of getUploadsDirs()) {
    assert.equal(fs.existsSync(path.join(dir, `prescription-${rxId}.pdf`)), false);
    assert.equal(fs.existsSync(path.join(dir, `prescription-${rxId}.pdf.json`)), false);
    assert.equal(fs.existsSync(path.join(dir, `prescription-appt-${type}-${apptId}.pdf`)), false);
    assert.equal(fs.existsSync(path.join(dir, `prescription-appt-${type}-${apptId}.pdf.json`)), false);
  }
});
