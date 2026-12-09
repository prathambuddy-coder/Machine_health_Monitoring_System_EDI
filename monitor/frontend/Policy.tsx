import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

export function PolicyForm({ mode, machineId }: { mode: string; machineId: string }) {
  const [message, setMessage] = useState("");
  const url = "/api/settings?mode=" + mode + "&machine_id=" + machineId;
  const query = useQuery({
    queryKey: ["policy", mode, machineId],
    queryFn: async () => {
      const r = await fetch(url);
      if (!r.ok) throw Error();
      return r.json();
    },
  });
  if (!query.data) return null;
  const policy = query.data;
  return (
    <section className="panel">
      <h2>Thresholds & scoring weights</h2>
      <p>
        Warning and critical limits use standardized deviation from this mode’s
        healthy baseline.
      </p>
      <form
        key={mode + "-" + machineId}
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const weights = Object.fromEntries(
            Object.keys(policy.weights).map((k) => [
              k,
              Number(fields.get(k)) / 100,
            ]),
          );
          try {
            const res = await fetch(url, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                warning: Number(fields.get("warning")),
                critical: Number(fields.get("critical")),
                weights,
              }),
            });
            setMessage(
              res.ok
                ? "Settings saved. New readings will use these limits."
                : "Check that weights total 100% and critical exceeds warning.",
            );
            if (res.ok) query.refetch();
          } catch {
            setMessage("Connection lost. Try again.");
          }
        }}
      >
        <div className="settings">
          {["warning", "critical", ...Object.keys(policy.weights)].map((k) => (
            <label key={k}>
              {k.replaceAll("_", " ")} {k in policy.weights ? "(%)" : ""}
              <input
                type="number"
                required
                step=".01"
                min="0"
                name={k}
                defaultValue={
                  k in policy.weights
                    ? Math.round(policy.weights[k] * 100)
                    : policy[k]
                }
              />
            </label>
          ))}
        </div>
        <button>Save settings</button> <small role="status">{message}</small>
      </form>
    </section>
  );
}

export function Evaluation({ mode, machineId }: { mode: string; machineId: string }) {
  const q = useQuery({
    queryKey: ["evaluation", mode, machineId],
    enabled: false,
    queryFn: async () => {
      const r = await fetch("/api/ml/evaluation?mode=" + mode + "&machine_id=" + machineId);
      if (!r.ok) throw Error();
      return r.json();
    },
  });
  return (
    <section className="panel">
      <h2>Model evaluation</h2>
      <p>
        Compare predicted anomalies with labeled synthetic operating scenarios.
      </p>
      <button onClick={() => q.refetch()} disabled={q.isFetching}>
        Evaluate model
      </button>
      {q.data &&
        (q.data.available ? (
          <div className="stat-strip">
            {["precision", "recall", "f1"].map((k) => (
              <div key={k}>
                <small>{k.toUpperCase()}</small>
                <b>{(100 * q.data[k]).toFixed(1)}%</b>
              </div>
            ))}
            <div>
              <small>Synthetic samples</small>
              <b>{q.data.count}</b>
            </div>
          </div>
        ) : (
          <p>{q.data.reason}</p>
        ))}
      {q.isError && <p>Evaluation unavailable.</p>}
    </section>
  );
}
