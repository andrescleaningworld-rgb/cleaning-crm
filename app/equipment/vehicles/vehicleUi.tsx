"use client";

// Shared pieces for the Vehicles screens: due colors, the driver list, and
// the one Add / Edit vehicle form. Same simple style as the Equipment
// screens (app/equipment/ui.tsx).
import { useEffect, useState } from "react";
import type { Vehicle, VehicleServiceItem, VehicleServiceLog } from "@/lib/vehiclesDb";
import { DUE_RANK, computeDue, reminderStatus, todayInCompanyTz, type DueInfo, type DueLevel, type ReminderStatus } from "@/lib/vehicleDue";
import type { Staff } from "../types";
import { BigButton, EquipmentPhoto, ErrorNote, PhotoUploadButton, inputClass } from "../ui";

export const DUE_STYLE: Record<DueLevel, { row: string; dot: string; card: string; label: string }> = {
  red: { row: "bg-red-50 text-red-900", dot: "bg-red-500", card: "border-red-400", label: "Overdue" },
  amber: { row: "bg-amber-50 text-amber-900", dot: "bg-amber-500", card: "border-amber-400", label: "Due soon" },
  green: { row: "bg-green-50 text-green-900", dot: "bg-green-500", card: "border-green-300", label: "OK" },
  gray: { row: "bg-gray-50 text-gray-600", dot: "bg-gray-400", card: "border-gray-200", label: "Not logged" },
};

export function dueForVehicle(vehicle: Vehicle, items: VehicleServiceItem[]): { item: VehicleServiceItem; due: DueInfo }[] {
  return items
    .filter((item) => item.vehicleId === vehicle.id && item.active)
    .map((item) => ({ item, due: computeDue(item, vehicle.currentMileage) }))
    .sort((a, b) => DUE_RANK[b.due.level] - DUE_RANK[a.due.level] || a.item.sortOrder - b.item.sortOrder);
}

export type ReminderRow = { item: VehicleServiceItem; status: ReminderStatus };

// Every reminder of this vehicle (on ones first, worst first), with its countdown.
export function reminderRows(vehicle: Vehicle, items: VehicleServiceItem[]): ReminderRow[] {
  return items
    .filter((item) => item.vehicleId === vehicle.id)
    .map((item) => ({ item, status: reminderStatus(item, vehicle.currentMileage) }))
    .sort(
      (a, b) =>
        Number(b.item.active) - Number(a.item.active) ||
        DUE_RANK[b.status.level] - DUE_RANK[a.status.level] ||
        a.item.sortOrder - b.item.sortOrder ||
        a.item.id - b.item.id
    );
}

export type VehicleDueSummary = { level: DueLevel; due: ReminderRow[]; worst: ReminderRow | null };

// For the card: the worst status of the ON reminders, and which ones are due (overdue first). null = no reminder on.
export function vehicleDue(vehicle: Vehicle, items: VehicleServiceItem[]): VehicleDueSummary | null {
  const on = reminderRows(vehicle, items).filter((row) => row.item.active);
  if (on.length === 0) return null;
  const worst = on[0];
  return { level: worst.status.level, due: on.filter((row) => row.status.level === "red" || row.status.level === "amber"), worst };
}

// The badge on a vehicle card: green OK, yellow due soon (500 mi / 30 days), red overdue, with what is due.
export function ReminderBadge({ summary }: { summary: VehicleDueSummary }) {
  const style: Record<DueLevel, string> = {
    green: "bg-green-600 text-white",
    amber: "bg-amber-400 text-amber-950",
    red: "bg-red-600 text-white",
    gray: "bg-gray-200 text-gray-700",
  };
  const names = summary.due.map((row) => row.item.name).join(", ");
  const words: Record<DueLevel, string> = { green: "OK", amber: `Due soon: ${names}`, red: `Overdue: ${names}`, gray: "Reminders: set last done" };
  return <span className={`inline-flex items-center rounded-full px-3 py-1 text-base font-black ${style[summary.level]}`}>{words[summary.level]}</span>;
}

// A linked vehicle that left the Bouncie account: kept as it is, for the office to retire.
export function NotOnBouncie() {
  return <p className="inline-block rounded-full bg-gray-200 px-3 py-1 text-base font-bold text-gray-800">Not on Bouncie anymore</p>;
}

export type BouncieChoice ={ imei: string; label: string; inBouncie: boolean };
export type BouncieInfo = { ready: boolean; connected: boolean; choices: BouncieChoice[] };

// The Bouncie vehicles to link to (office only; names only, never a location).
export function useBouncieChoices(): BouncieInfo {
  const [info, setInfo] = useState<BouncieInfo>({ ready: false, connected: false, choices: [] });
  useEffect(() => {
    fetch("/api/vehicles/bouncie", { cache: "no-store" })
      .then((res) => res.json())
      .then((data: { success?: boolean } & Partial<BouncieInfo>) => {
        if (data.success) setInfo({ ready: data.ready === true, connected: data.connected === true, choices: data.choices ?? [] });
      })
      .catch(() => {
        // the Bouncie box just stays hidden until reload
      });
  }, []);
  return info;
}

// Mileage from Bouncie now: every linked vehicle, or one. "" = done, else why not.
export async function refreshBouncieMileage(vehicleId?: number): Promise<{ error: string; updated: number; mileage: number | null }> {
  try {
    const res = await fetch("/api/vehicles/bouncie", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "refresh", ...(vehicleId !== undefined ? { vehicleId } : {}) }),
    });
    const data = (await res.json()) as { success?: boolean; error?: string; updated?: number; mileage?: number | null };
    if (!data.success) return { error: data.error || "Bouncie mileage did not load. Try again.", updated: 0, mileage: null };
    return { error: "", updated: data.updated ?? 0, mileage: data.mileage ?? null };
  } catch {
    return { error: "No connection. Try again.", updated: 0, mileage: null };
  }
}

// "Sep 10" (this year) or "Sep 10, 2025".
export function formatMonthDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const sameYear = String(y) === todayInCompanyTz().slice(0, 4);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

// "Alignment · Sep 10 · 48,200 mi"
export function lastServiceText(log: VehicleServiceLog): string {
  return [log.serviceType, formatMonthDay(log.doneOn), log.mileage !== null ? formatMiles(log.mileage) : null].filter(Boolean).join(" · ");
}

export function DueDot({ level }: { level: DueLevel }) {
  return <span className={`inline-block h-4 w-4 shrink-0 rounded-full ${DUE_STYLE[level].dot}`} aria-label={DUE_STYLE[level].label} />;
}

export function formatMiles(n: number | null): string {
  return n === null ? "—" : `${n.toLocaleString("en-US")} mi`;
}

// Drivers = the existing Staff list (Sheets Staff tab via /api/staff).
export function useStaffList(): Staff[] {
  const [staff, setStaff] = useState<Staff[]>([]);
  useEffect(() => {
    fetch("/api/staff", { cache: "no-store" })
      .then((res) => res.json())
      .then((data: { success?: boolean; staff?: Staff[] }) => {
        if (data.success && Array.isArray(data.staff)) setStaff(data.staff);
      })
      .catch(() => {
        // driver picker just shows "No driver" until reload
      });
  }, []);
  return staff;
}

type VehicleDraft = {
  name: string;
  plate: string;
  driverStaffId: string;
  currentMileage: string;
  vin: string;
  year: string;
  make: string;
  model: string;
  photoUrl: string;
};

function draftFrom(vehicle: Vehicle | null): VehicleDraft {
  return {
    name: vehicle?.name ?? "",
    plate: vehicle?.plate ?? "",
    driverStaffId: vehicle?.driverStaffId ?? "",
    currentMileage: "",
    vin: vehicle?.vin ?? "",
    year: vehicle?.year ? String(vehicle.year) : "",
    make: vehicle?.make ?? "",
    model: vehicle?.model ?? "",
    photoUrl: vehicle?.photoUrl ?? "",
  };
}

// Add (vehicle = null → POST /api/vehicles) or Edit (POST action "update").
// Mileage is only asked when adding — after that it has its own button.
// A vehicle on Bouncie: name, driver, year, make, model and VIN come from
// Bouncie (driver: Settings → Bouncie), so they are shown but not typed here.
export const onBouncie = (vehicle: Vehicle | null) => Boolean(vehicle?.bouncieImei && !vehicle.notOnBouncie);
export function VehicleForm({
  vehicle,
  staff,
  onSaved,
  onCancel,
}: {
  vehicle: Vehicle | null;
  staff: Staff[];
  onSaved: (id: number) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<VehicleDraft>(() => draftFrom(vehicle));
  const [showMore, setShowMore] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (field: keyof VehicleDraft) => (value: string) => setDraft((d) => ({ ...d, [field]: value }));

  const drivers = staff.filter((s) => s.active || s.id === draft.driverStaffId);
  const locked = onBouncie(vehicle);

  async function save() {
    if (!draft.name.trim()) {
      setError("Type a name first.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const payload = { ...draft, driverStaffId: draft.driverStaffId || null };
      const res = await fetch(vehicle ? `/api/vehicles/${vehicle.id}` : "/api/vehicles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vehicle ? { action: "update", ...payload } : payload),
      });
      const data = (await res.json()) as { success?: boolean; id?: number; error?: string };
      if (!data.success) {
        setError(data.error || "Could not save. Try again.");
        return;
      }
      onSaved(vehicle ? vehicle.id : data.id ?? 0);
    } catch {
      setError("No connection. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4 rounded-3xl bg-white p-5 shadow-sm">
      {locked ? (
        <p className="rounded-xl bg-blue-50 px-4 py-3 text-lg font-semibold text-blue-900">
          Name, driver, year, make, model, VIN and mileage come from Bouncie. Change the driver in Settings → Bouncie.
        </p>
      ) : null}
      <label className="block">
        <span className="text-lg font-bold text-gray-800">Name</span>
        <input value={draft.name} disabled={locked} onChange={(e) => set("name")(e.target.value)} placeholder="e.g. White van" className={inputClass} />
      </label>
      <label className="block">
        <span className="text-lg font-bold text-gray-800">License plate</span>
        <input value={draft.plate} onChange={(e) => set("plate")(e.target.value)} className={`${inputClass} uppercase`} />
      </label>
      <label className="block">
        <span className="text-lg font-bold text-gray-800">Driver</span>
        <select value={draft.driverStaffId} disabled={locked} onChange={(e) => set("driverStaffId")(e.target.value)} className={inputClass}>
          <option value="">No driver</option>
          {drivers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {!vehicle ? (
        <label className="block">
          <span className="text-lg font-bold text-gray-800">Mileage now</span>
          <input
            type="number"
            inputMode="numeric"
            value={draft.currentMileage}
            onChange={(e) => set("currentMileage")(e.target.value)}
            placeholder="The number on the dashboard"
            className={inputClass}
          />
        </label>
      ) : null}

      <button type="button" onClick={() => setShowMore((v) => !v)} aria-expanded={showMore} className="min-h-[48px] text-lg font-bold text-blue-700">
        {showMore ? "▾ Hide more details" : "▸ More details (photo, VIN, year, make, model)"}
      </button>

      {showMore ? (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-3 sm:flex-row">
            <EquipmentPhoto url={draft.photoUrl} name={draft.name || "Vehicle"} className="h-32 w-32 shrink-0 rounded-2xl" />
            <div className="grid w-full gap-2">
              <PhotoUploadButton label={draft.photoUrl ? "Change photo" : "Add photo"} onUploaded={set("photoUrl")} onUploadingChange={setUploading} onError={setError} />
              {draft.photoUrl ? (
                <button type="button" onClick={() => set("photoUrl")("")} className="text-base font-semibold text-gray-500 underline">
                  Remove photo
                </button>
              ) : null}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="block">
              <span className="text-lg font-bold text-gray-800">Year</span>
              <input type="number" inputMode="numeric" value={draft.year} disabled={locked} onChange={(e) => set("year")(e.target.value)} className={inputClass} />
            </label>
            <label className="block">
              <span className="text-lg font-bold text-gray-800">Make</span>
              <input value={draft.make} disabled={locked} onChange={(e) => set("make")(e.target.value)} placeholder="e.g. Ford" className={inputClass} />
            </label>
            <label className="block">
              <span className="text-lg font-bold text-gray-800">Model</span>
              <input value={draft.model} disabled={locked} onChange={(e) => set("model")(e.target.value)} placeholder="e.g. Transit" className={inputClass} />
            </label>
          </div>
          <label className="block">
            <span className="text-lg font-bold text-gray-800">VIN</span>
            <input value={draft.vin} disabled={locked} onChange={(e) => set("vin")(e.target.value)} maxLength={17} className={`${inputClass} uppercase`} />
          </label>
        </div>
      ) : null}

      <ErrorNote message={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <BigButton label="Cancel" onClick={onCancel} disabled={saving} />
        <BigButton icon="✔" label={saving ? "Saving…" : vehicle ? "Save changes" : "Add vehicle"} tone="green" onClick={save} disabled={saving || uploading} />
      </div>
    </div>
  );
}
