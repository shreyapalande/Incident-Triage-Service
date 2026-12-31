import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import type { SampleAlert } from "../types";

/** Lets visitors send a preset alert through the live pipeline. Renders nothing unless the server is in demo mode. */
export function DemoPanel() {
  const navigate = useNavigate();
  const [samples, setSamples] = useState<SampleAlert[]>([]);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // The dashboard still works without the demo panel, so a failure just hides it.
    api.getDemo().then((demo) => setSamples(demo.samples), () => {});
  }, []);

  if (samples.length === 0) return null;

  async function send(sampleId: string) {
    setSendingId(sampleId);
    setError(null);
    try {
      const incident = await api.sendSampleAlert(sampleId);
      navigate(`/incidents/${incident.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setSendingId(null);
    }
  }

  return (
    <section className="card demo-panel" aria-labelledby="demo-title">
      <h2 className="demo-title" id="demo-title">
        Try a sample alert
      </h2>
      <p className="page-description">
        Pick one and Gemini will triage it live, usually within a few seconds. The incidents below
        are fictional, and everything is cleared after 24 hours.
      </p>
      <div className="demo-samples">
        {samples.map((sample) => (
          <button
            key={sample.id}
            className="demo-sample"
            onClick={() => send(sample.id)}
            disabled={sendingId !== null}
          >
            <span className="demo-sample-title">{sample.title}</span>
            <span className="demo-sample-source">
              {sendingId === sample.id ? (
                <>
                  <span className="spinner" /> Triaging…
                </>
              ) : (
                sample.source
              )}
            </span>
          </button>
        ))}
      </div>
      {error && (
        <p className="demo-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
