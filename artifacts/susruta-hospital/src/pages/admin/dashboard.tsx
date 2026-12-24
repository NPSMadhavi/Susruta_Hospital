import React, { useEffect, useState, useCallback } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { Link } from "wouter";
import { Users, Calendar as CalendarIcon, Clock, Video, ArrowRight, Activity, Globe } from "lucide-react";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export default function AdminDashboard() {
  const [appointmentSummary, setAppointmentSummary] = useState<{
    totalCount: number;
    pendingCount: number;
    completedCount: number;
    recentAppointments: any[];
  }>({ totalCount: 0, pendingCount: 0, completedCount: 0, recentAppointments: [] });
  const [appointmentsLoading, setAppointmentsLoading] = useState(true);
  const [onlineAppts, setOnlineAppts] = useState<any[]>([]);
  const [onlineLoading, setOnlineLoading] = useState(true);
  const [recentPage, setRecentPage] = useState(1);
  const PAGE_SIZE = 10;

  const [onlineError, setOnlineError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    fetch(`${BASE}/api/appointments/summary`, { credentials: "include" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((data) => {
        if (!current) return;
        setAppointmentSummary({
          totalCount: Number(data.totalCount) || 0,
          pendingCount: Number(data.pendingCount) || 0,
          completedCount: Number(data.completedCount) || 0,
          recentAppointments: Array.isArray(data.recentAppointments) ? data.recentAppointments : [],
        });
      })
      .catch((error) => {
        if (current) console.error("[AdminDashboard] Error fetching appointment summary:", error);
      })
      .finally(() => {
        if (current) setAppointmentsLoading(false);
      });
    return () => { current = false; };
  }, []);

  const appointments = appointmentSummary.recentAppointments;

  // Visitor statistics state
  const [visitorStats, setVisitorStats] = useState<{
    viewingNow: number;
    todayVisitors: number;
    totalUniqueVisitors: number;
    liveVisitors: number;
  }>({
    viewingNow: 0,
    todayVisitors: 0,
    totalUniqueVisitors: 0,
    liveVisitors: 0,
  });
  const [visitorLoading, setVisitorLoading] = useState(true);

  const fetchVisitorStats = useCallback(async () => {
    try {
      const res = await fetch(`${BASE}/api/admin/visitors/stats`, { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        const viewingNow = Number(data.viewingNow ?? data.liveVisitors) || 0;
        setVisitorStats({
          viewingNow,
          todayVisitors: Number(data.todayVisitors) || 0,
          totalUniqueVisitors: Number(data.totalUniqueVisitors) || 0,
          liveVisitors: viewingNow,
        });
      }
    } catch {
      // Non-blocking fail-safe
    } finally {
      setVisitorLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchVisitorStats();
    const interval = setInterval(fetchVisitorStats, 30000);
    return () => clearInterval(interval);
  }, [fetchVisitorStats]);

  useEffect(() => {
    fetch(`${BASE}/api/online-appointments/admin`, { credentials: "include" })
      .then(async r => {
        if (!r.ok) {
          const errData = await r.json().catch(() => ({}));
          throw new Error(errData.message || `HTTP ${r.status}`);
        }
        return r.json();
      })
      .then(data => {
        setOnlineAppts(Array.isArray(data) ? data : []);
        setOnlineError(null);
      })
      .catch(err => {
        console.error("[AdminDashboard] Error fetching online appointments:", err.message);
        setOnlineError(err.message || "Failed to load online appointments.");
      })
      .finally(() => setOnlineLoading(false));
  }, []);

  const pending = appointmentSummary.pendingCount;
  const completedOffline = appointmentSummary.completedCount;
  const completedOnline = onlineAppts.filter(a => a.status === 'completed').length;

  const formatTime12h = (timeStr?: string) => {
    if (!timeStr) return "";
    const [h, m] = timeStr.split(":").map(Number);
    if (isNaN(h)) return timeStr;
    const ampm = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 || 12;
    return `${h12}:${m < 10 ? "0" + m : m} ${ampm}`;
  };

  const formatStatus = (s: string) => {
    const normalized = (s || "").trim().toLowerCase();
    if (!normalized || normalized === "confirmed" || normalized === "arrived" || normalized === "pending") return "Pending";
    if (normalized === "booked") return "Booked";
    if (normalized === "in_queue") return "In Queue";
    if (normalized === "in_progress") return "In Progress";
    if (normalized === "reschedule_proposed" || normalized === "reschedule_accepted" || normalized === "rescheduled") return "Rescheduled";
    if (normalized === "no_show" || normalized === "no-show") return "No-Show";
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  };

  const normalizedOffline = appointments.map((a: any) => ({
    id: `offline-${a.id}`,
    patientName: a.patientName || a.patient?.name || "Unknown Patient",
    dateTime: `${a.date || ''} ${a.timeSlot ? 'at ' + a.timeSlot : ''}`.trim(),
    phone: a.patientPhone || a.patient?.phone || "N/A",
    type: "Offline" as const,
    status: formatStatus(a.status),
    sortKey: a.createdAt || a.date || "",
  }));

  const normalizedOnline = onlineAppts.map((a: any) => {
    const slotDate = a.slot?.date || a.createdAt?.split("T")[0] || "";
    const slotTime = a.slot ? `${formatTime12h(a.slot.startTime)} - ${formatTime12h(a.slot.endTime)}` : "";
    return {
      id: `online-${a.id}`,
      patientName: a.patient?.name || "Unknown Patient",
      dateTime: `${slotDate} ${slotTime ? 'at ' + slotTime : ''}`.trim(),
      phone: a.patient?.phone || "N/A",
      type: "Online" as const,
      status: formatStatus(a.status),
      sortKey: a.createdAt || slotDate || "",
    };
  });

  const allRequests = [...normalizedOffline, ...normalizedOnline].sort((a, b) => 
    b.sortKey.localeCompare(a.sortKey)
  );

  const paginatedRequests = allRequests.slice((recentPage - 1) * PAGE_SIZE, recentPage * PAGE_SIZE);

  return (
    <AdminLayout>
      <div className="mb-8">
        <h1 className="text-3xl font-sans font-bold text-foreground">Overview</h1>
        <p className="text-muted-foreground">Welcome to Susruta Hospital Admin Panel.</p>
      </div>


      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <div className="bg-white p-6 rounded-2xl border border-border shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-muted-foreground text-sm">Total Offline <br></br> Consultations</h3>
            <div className="p-2 bg-primary/10 text-primary rounded-lg"><Users size={18}/></div>
          </div>
          <p className="text-4xl font-bold font-sans">{appointmentsLoading ? '-' : appointmentSummary.totalCount}</p>
        </div>
        
        <div className="bg-white p-6 rounded-2xl border border-border shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-muted-foreground text-sm">Pending Offline<br></br> Consultations</h3>
            <div className="p-2 bg-yellow-500/10 text-yellow-600 rounded-lg"><Clock size={18}/></div>
          </div>
          <p className="text-4xl font-bold font-sans text-yellow-600">{appointmentsLoading ? '-' : pending}</p>
        </div>

        <div className="bg-white p-6 rounded-2xl border border-border shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-muted-foreground text-sm">Completed Offline<br></br> Consultations</h3>
            <div className="p-2 bg-green-500/10 text-green-600 rounded-lg"><CalendarIcon size={18}/></div>
          </div>
          <p className="text-4xl font-bold font-sans text-green-600">{appointmentsLoading ? '-' : completedOffline}</p>
        </div>

        <div className="bg-white p-6 rounded-2xl border border-border shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-muted-foreground text-sm">Completed Online<br></br> Consultations</h3>
            <div className="p-2 bg-blue-500/10 text-blue-600 rounded-lg"><Video size={18}/></div>
          </div>
          <p className="text-4xl font-bold font-sans text-blue-600">{onlineLoading ? '-' : completedOnline}</p>
        </div>
      </div>

      <div className={cn("bg-white rounded-2xl border border-border shadow-sm overflow-hidden flex flex-col", allRequests.length > PAGE_SIZE && "min-h-[580px]")}>
        <div className="p-6 border-b border-border flex justify-between items-center shrink-0">
          <h2 className="font-bold text-lg">Recent Requests</h2>
          <Link href="/admin/appointments" className="px-4 py-1.5 rounded-xl border border-[#EDEFEB] text-xs font-bold font-sans text-gray-600 bg-white hover:bg-gray-50 transition-colors">View All</Link>
        </div>
        <div className="p-0 flex-1 flex flex-col justify-between">
          {appointmentsLoading ? (
            <div className="p-6 text-center text-muted-foreground flex-1 flex items-center justify-center">Loading...</div>
          ) : (
            <div className="flex-1 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/50 text-muted-foreground">
                  <tr>
                    <th className="p-4 font-medium">Patient</th>
                    <th className="p-4 font-medium">Date & Time</th>
                    <th className="p-4 font-medium">Phone</th>
                    <th className="p-4 font-medium">Type</th>
                    <th className="p-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginatedRequests.map(apt => (
                    <tr key={apt.id} className="hover:bg-muted/30">
                      <td className="p-4 font-medium text-foreground">{apt.patientName}</td>
                      <td className="p-4">{apt.dateTime}</td>
                      <td className="p-4">{apt.phone}</td>
                      <td className="p-4 text-left">
                        <span className="font-semibold text-[#1B3227]">
                          {apt.type}
                        </span>
                      </td>
                      <td className="p-4">
                        <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold ${
                          apt.status.toLowerCase() === 'completed'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : apt.status.toLowerCase() === 'pending'
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : apt.status.toLowerCase() === 'in queue'
                            ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            : apt.status.toLowerCase() === 'in progress'
                            ? 'bg-orange-50 text-orange-700 border border-orange-200'
                            : apt.status.toLowerCase() === 'rescheduled'
                            ? 'bg-orange-50 text-orange-700 border border-orange-200'
                            : 'bg-gray-50 text-gray-700 border border-gray-200'
                        }`}>
                          {apt.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {allRequests.length === 0 && (
                    <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">No recent requests found.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          {!appointmentsLoading && (
            <AdminPagination
              currentPage={recentPage}
              totalItems={allRequests.length}
              pageSize={PAGE_SIZE}
              onPageChange={setRecentPage}
              itemLabel="requests"
            />
          )}
        </div>
      </div>
    </AdminLayout>
  );
}
