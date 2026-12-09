export type Sample = { time: number; [key: string]: any };
export function WindowStats({
  rows,
  field,
  label,
  unit,
}: {
  rows: Sample[];
  field: string;
  label: string;
  unit: string;
}) {
  const values = rows.map((r) => r[field]).filter((v) => typeof v === "number");
  const metrics = values.length
    ? [
        Math.min(...values),
        values.reduce((a, b) => a + b, 0) / values.length,
        Math.max(...values),
      ]
    : [];
  return (
    <section className="panel">
      <h2>{label} statistics</h2>
      <div className="stat-strip">
        {["Minimum", "Average", "Maximum"].map((name, i) => (
          <div key={name}>
            <small>{name}</small>
            <b>
              {metrics[i]?.toFixed(2) ?? "—"} <small>{unit}</small>
            </b>
          </div>
        ))}
      </div>
    </section>
  );
}

export function OperatingWindow({
  rows,
  last,
  decision,
  online,
}: {
  rows: Sample[];
  last: Sample;
  decision: any;
  online: boolean;
}) {
  let runtime = 0;
  for (let i = 1; i < rows.length; i++) {
    const gap = rows[i].time - rows[i - 1].time;
    if (gap <= 60 && rows[i].power_w > 0 && rows[i - 1].power_w > 0)
      runtime += gap;
  }
  const affected = rows.filter(
    (r) => r.violations.length || r.ml === "Anomaly",
  );
  return (
    <section className="panel">
      <h2>Operating window</h2>
      <div className="stat-strip">
        <div>
          <small>Observed runtime</small>
          <b>{Math.floor(runtime / 60)} min</b>
        </div>
        <div>
          <small>Flagged readings</small>
          <b>{affected.length}</b>
        </div>
        <div>
          <small>Sensors online</small>
          <b>
            {online
              ? Object.values(last.sensor_status || {}).filter(Boolean).length
              : 0}{" "}
            / {Object.keys(last.sensor_status || {}).length || 3}
          </b>
        </div>
        <div>
          <small>Latest decision</small>
          <b>{decision?.condition || "Pending"}</b>
          <small>{decision?.source}</small>
        </div>
      </div>
    </section>
  );
}
