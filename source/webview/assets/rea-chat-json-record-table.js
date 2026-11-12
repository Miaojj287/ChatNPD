// Additional immutable compositions for new source-bound JSON record facts.
// Existing successful program digests and their validators remain unchanged.
export const RESEARCH_JSON_RECORD_TABLE_VIEW_CODE_SHA256 = "33fc86886a3eb57976008de4720fcc05b5a4661ae23f09b7699cb4b7aac4a39d";
export const RESEARCH_JSON_RECORD_SELECTOR_TABLE_VIEW_CODE_SHA256 = "51355dcab981e84a966f04e5c3dc1138b67178a93ccbb221e6cea756a109b546";
export function isJsonRecordTableProgramDigest(program, codeSha256) {
  const data = program?.constants?.researchView;
  return [RESEARCH_JSON_RECORD_TABLE_VIEW_CODE_SHA256, RESEARCH_JSON_RECORD_SELECTOR_TABLE_VIEW_CODE_SHA256].includes(codeSha256)
    && program.requiredComponents?.length === 0 && data?.version === 1 && data.chartType === "table"
    && Array.isArray(data.metrics) && data.metrics.length > 0
    && data.metrics.every(metric => typeof metric.value === "string" && /^metric-[a-f0-9]{24}$/.test(metric.value) && typeof metric.label === "string")
    && Array.isArray(data.rows) && data.rows.length > 0 && data.rows.length <= 64
    && data.rows.some(row => Array.isArray(row.jsonRecordFields))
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
      && [row.unit, row.modelVersion, row.asOf].every(value => value === null || typeof value === "string")
      && (row.jsonRecordFields === undefined || Array.isArray(row.jsonRecordFields) && row.jsonRecordFields.length >= 10 && row.jsonRecordFields.length <= 25
        && row.jsonRecordFields.every(field => typeof field?.field === "string" && field.field.length > 0 && field.field.length <= 80
          && typeof field.value === "string" && field.value.length > 0 && field.value.length <= 2400)));
}
