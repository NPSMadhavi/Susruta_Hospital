export interface InhouseQueueCandidate {
  id: number;
  status: string;
  paymentStatus: string | null;
  arrivedAt: Date | string | null;
  createdAt: Date | string;
  rescheduleChosen: string | null;
}

export function selectInhouseQueueCandidates<T extends InhouseQueueCandidate>(
  rows: T[],
  sessionName: "morning" | "evening",
  availableSlots: number,
  resolveSession: (row: T) => string
): T[] {
  if (availableSlots <= 0) return [];
  return rows
    .filter((row) =>
      resolveSession(row) === sessionName &&
      row.paymentStatus === "paid" &&
      ((row.status === "arrived" && Boolean(row.arrivedAt)) ||
        ((row.status === "pending" || row.status === "rescheduled") &&
          (Boolean(row.rescheduleChosen) || row.status === "rescheduled")))
    )
    .sort((a, b) => {
      const priority = Number(b.rescheduleChosen === "priority") - Number(a.rescheduleChosen === "priority");
      if (priority) return priority;
      const resched = Number(Boolean(b.rescheduleChosen)) - Number(Boolean(a.rescheduleChosen));
      if (resched) return resched;
      const aTime = a.arrivedAt ? new Date(a.arrivedAt).getTime() : new Date(a.createdAt).getTime();
      const bTime = b.arrivedAt ? new Date(b.arrivedAt).getTime() : new Date(b.createdAt).getTime();
      return (aTime - bTime) || a.id - b.id;
    })
    .slice(0, availableSlots);
}

export function canStartInhouseConsultation(activeConsultations: number): boolean {
  return activeConsultations === 0;
}
