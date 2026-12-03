"use client";

// Vehicles (inside Equipment): one big "Add vehicle" button, a search box,
// and a photo card per vehicle with ONE status line: the oil change reminder
// (red overdue / amber due soon / green OK) + the last service logged, and a
// badge with the same color. Mileage of vehicles linked to Bouncie comes from
// Bouncie (daily, or "Refresh mileage"). Retired vehicles sit under a
// "Retired" chip. Postgres via /api/vehicles. Office only.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Vehicle, VehicleServiceItem, VehicleServiceLog } from "@/lib/vehiclesDb";
import { AddButton } from "@/app/ui";
import { BigButton, EquipmentPhoto, EquipmentShell, ErrorNote } from "../ui";
import { DUE_STYLE, DueDot, NotOnBouncie, ReminderBadge, formatMiles, lastServiceText, refreshBouncieMileage, useStaffList, vehicleDue } from "./vehicleUi";

export default function VehiclesPage() {
  const staff = useStaffList();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [items, setItems] = useState<VehicleServiceItem[]>([]);
  const [lastLogs, setLastLogs] = useState<VehicleServiceLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [showRetired, setShowRetired] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/vehicles", { cache: "no-store" });
      const data = (await res.json()) as { success?: boolean; vehicles?: Vehicle[]; items?: VehicleServiceItem[]; lastLogs?: VehicleServiceLog[]; error?: string };
      if (!data.success) setLoadError(data.error || "Could not load vehicles.");
      else {
        setLoadError("");
        setVehicles(data.vehicles ?? []);
        setItems(data.items ?? []);
        setLastLogs(data.lastLogs ?? []);
      }
    } catch {
      setLoadError("No connection. Reload the page.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const linkedCount = vehicles.filter((v) => v.active && v.bouncieImei && !v.notOnBouncie).length;

  async function refresh() {
    setRefreshing(true);
    setRefreshNote("");
    const result = await refreshBouncieMileage();
    setRefreshing(false);
    if (result.error) {
      setRefreshNote(result.error);
      return;
    }
    setRefreshNote(result.updated === 0 ? "Mileage is up to date." : `Mileage updated on ${result.updated} vehicle${result.updated === 1 ? "" : "s"}.`);
    await load();
  }

  const staffName = useMemo(() => new Map(staff.map((s) => [s.id, s.name])), [staff]);
  const retiredCount = vehicles.filter((v) => !v.active).length;
  const query = search.trim().toLowerCase();
  const shown = vehicles.filter(
    (v) =>
      v.active !== showRetired &&
      (!query ||
        [v.name, v.plate, v.make, v.model, v.driverStaffId ? staffName.get(v.driverStaffId) ?? "" : ""].some((t) => t.toLowerCase().includes(query)))
  );

  return (
    <EquipmentShell
      back={{ href: "/equipment", label: "Equipment" }}
      title="Vehicles"
      addAction={<AddButton href="/equipment/vehicles/new">Add vehicle</AddButton>}
    >

      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="🔍 Search by name, plate or driver"
        aria-label="Search vehicles"
        className="min-h-[64px] w-full rounded-2xl border-2 border-gray-300 bg-white px-5 text-xl outline-none focus:border-blue-600"
      />

      <div className="flex flex-wrap gap-2">
        {[false, true].map((retired) => (
          <button
            key={String(retired)}
            type="button"
            onClick={() => setShowRetired(retired)}
            aria-pressed={showRetired === retired}
            className={`min-h-[52px] rounded-full border-2 px-4 text-lg font-bold ${
              showRetired === retired ? "border-blue-700 bg-blue-700 text-white" : "border-gray-300 bg-white text-gray-800 hover:bg-gray-100"
            }`}
          >
            {retired ? `Retired ${retiredCount}` : `In use ${vehicles.length - retiredCount}`}
          </button>
        ))}
      </div>

      <ErrorNote message={loadError} />

      {linkedCount > 0 ? (
        <div className="space-y-2">
          <BigButton icon="🔄" label={refreshing ? "Getting mileage from Bouncie…" : "Refresh mileage"} onClick={refresh} disabled={refreshing} className="w-full" />
          {refreshNote ? <p className="px-1 text-lg font-semibold text-gray-700">{refreshNote}</p> : null}
        </div>
      ) : null}

      {loading ? (
        <p className="p-8 text-center text-xl text-gray-600">Loading…</p>
      ) : shown.length === 0 && !loadError ? (
        <p className="rounded-2xl bg-white p-8 text-center text-xl text-gray-600 shadow-sm">
          {query ? "Nothing matches that search." : showRetired ? "No retired vehicles." : "No vehicles yet — tap Add vehicle."}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((vehicle) => {
            // The worst of its ON reminders (oil change, tires...): badge, card color and line.
            const due = vehicleDue(vehicle, items);
            const oil = due?.worst ? { level: due.level, text: `${due.worst.item.name}: ${due.worst.status.text}` } : null;
            const last = lastLogs.find((l) => l.vehicleId === vehicle.id);
            const statusLine = [oil?.text, last ? `Last: ${lastServiceText(last)}` : null].filter(Boolean).join(" · ");
            return (
              <Link
                key={vehicle.id}
                href={`/equipment/vehicles/${vehicle.id}`}
                className={`overflow-hidden rounded-3xl border-4 bg-white shadow-sm transition hover:shadow-md ${
                  vehicle.active && oil ? DUE_STYLE[oil.level].card : "border-gray-200"
                }`}
              >
                <EquipmentPhoto url={vehicle.photoUrl} name={vehicle.name} className="h-40 w-full" />
                <div className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-2xl font-black text-gray-900">{vehicle.name}</p>
                    {vehicle.active && due ? <ReminderBadge summary={due} /> : null}
                  </div>
                  <p className="text-lg text-gray-600">
                    {[
                      vehicle.plate,
                      vehicle.driverStaffId ? staffName.get(vehicle.driverStaffId) : null,
                      `${formatMiles(vehicle.currentMileage)}${vehicle.bouncieImei && !vehicle.notOnBouncie ? " (Bouncie)" : ""}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {vehicle.notOnBouncie && vehicle.active ? <NotOnBouncie /> : null}
                  {vehicle.active && statusLine ? (
                    <p className={`flex items-center gap-2 rounded-xl px-3 py-2 text-lg font-semibold ${DUE_STYLE[oil?.level ?? "gray"].row}`}>
                      {oil ? <DueDot level={oil.level} /> : null}
                      {statusLine}
                    </p>
                  ) : null}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </EquipmentShell>
  );
}
