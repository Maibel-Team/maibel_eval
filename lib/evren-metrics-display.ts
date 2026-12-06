import type { EvrenMetrics } from "./types";

/** Display observations without treating an old requested model as a current policy. */
export function formatObservedModels(metrics: EvrenMetrics): string {
  const recorded = metrics.observed_models ?? metrics.effective_models;
  const models = (recorded ?? metrics.calls?.map((call) => call.model) ?? [])
    .filter((value): value is string => typeof value === "string" && value.length > 0);
  if (models.length) return `Observed: ${[...new Set(models)].join(", ")}`;
  if (metrics.flash_model) return `Historical requested model: ${metrics.flash_model}`;
  return "Model not reported";
}
