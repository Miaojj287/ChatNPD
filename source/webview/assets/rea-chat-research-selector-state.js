// This digest only admits the new fixed source-bound table composition. The
// original DIL runner and component directory render its selectors and table.
// Earlier saved programs retain their independent allowlist and state.
export const RESEARCH_SELECTOR_TABLE_VIEW_CODE_SHA256 = "fe20f0ead499ac7d8f72fd613fd2d9d7dbfa64a33fed0f308f6557b9e476ed16";
export function isResearchSelectorTableProgramDigest(program, codeSha256) {
  const data = program?.constants?.researchView;
  return codeSha256 === RESEARCH_SELECTOR_TABLE_VIEW_CODE_SHA256 && program.requiredComponents?.length === 0
    && data?.version === 1 && data.chartType === "table" && Array.isArray(data.metrics) && data.metrics.length > 0
    && data.metrics.every(metric => typeof metric.value === "string" && /^metric-[a-f0-9]{24}$/.test(metric.value) && typeof metric.label === "string")
    && Array.isArray(data.rows) && data.rows.length > 0 && data.rows.length <= 64
    && data.rows.every(row => typeof row.factId === "string" && /^rf_[a-f0-9]{32}$/.test(row.factId)
      && typeof row.subject === "string" && row.subject.length > 0 && typeof row.property === "string" && row.property.length > 0
      && data.metrics.some(metric => metric.value === row.metric) && row.status === "supported" && row.associationStatus === "direct"
      && ["string", "boolean", "number"].includes(row.valueType) && typeof row.value === row.valueType
      && (row.valueType !== "number" || Number.isFinite(row.value))
      && typeof row.sourceValueLiteral === "string" && row.sourceValueLiteral.length > 0
      && typeof row.sourceLabel === "string" && typeof row.sourceUrl === "string" && /^https?:\/\//.test(row.sourceUrl)
      && typeof row.sourceSha256 === "string" && /^[a-f0-9]{64}$/.test(row.sourceSha256)
      && typeof row.retrievedAt === "string" && Number.isFinite(Date.parse(row.retrievedAt))
      && typeof row.quote === "string" && row.quote.length > 0
      && [row.unit, row.modelVersion, row.asOf].every(value => value === null || typeof value === "string"));
}
