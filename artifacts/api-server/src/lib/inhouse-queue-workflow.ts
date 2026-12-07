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
      row.status === "arrived" &&
      row.paymentStatus === "paid" &&
      Boolean(row.arrivedAt)
    )
    .sort((a, b) => {
      const priority = Number(b.rescheduleChosen === "priority") - Number(a.rescheduleChosen === "priority");
      if (priority) return priority;
      const arrival = new Date(a.arrivedAt!).getTime() - new Date(b.arrivedAt!).getTime();
      return arrival || a.id - b.id;
    })
    .slice(0, availableSlots);
}

export function canStartInhouseConsultation(activeConsultations: number): boolean {
  return activeConsultations === 0;
}
