import { isResearchSelectorTableProgramDigest } from "./rea-chat-research-selector-state.js";
import { isJsonRecordTableProgramDigest } from "./rea-chat-json-record-table.js";
// Only the host-produced scalar table uses this immutable program. The
// existing chart program remains separately frozen and unchanged.
export const RESEARCH_TABLE_VIEW_CODE_SHA256="f1e336443d325b85a538041c2db7b5c2f3dbf39231a5d9697322c0e2cce32931";
export const RESEARCH_READABLE_TABLE_VIEW_CODE_SHA256="74de15263fa374221f78cfcb842d1fd8f5787c7d33d1d4718c2a35f16340a828";
export function isResearchTableProgramDigest(program,codeSha256){
 if(isJsonRecordTableProgramDigest(program,codeSha256))return true;
 if(isResearchSelectorTableProgramDigest(program,codeSha256))return true;
 const data=program?.constants?.researchView;
 return [RESEARCH_TABLE_VIEW_CODE_SHA256,RESEARCH_READABLE_TABLE_VIEW_CODE_SHA256].includes(codeSha256)&&program.requiredComponents?.length===0
  &&data?.version===1&&data.chartType==="table"&&Array.isArray(data.rows)&&data.rows.length>0&&data.rows.length<=64
  &&data.rows.every(row=>row.status==="supported"&&row.associationStatus==="direct"&&["string","boolean","number"].includes(row.valueType)
   &&typeof row.value===row.valueType&&(row.valueType!=="number"||Number.isFinite(row.value))
   &&typeof row.sourceValueLiteral==="string"&&row.sourceValueLiteral.length>0&&typeof row.sourceUrl==="string"&&/^https?:\/\//.test(row.sourceUrl)
   &&typeof row.sourceSha256==="string"&&/^[a-f0-9]{64}$/.test(row.sourceSha256)
   &&[row.unit,row.modelVersion,row.asOf].every(value=>value===null||typeof value==="string"));
}
