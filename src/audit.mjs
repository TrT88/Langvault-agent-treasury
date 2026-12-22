import {appendFile,mkdir} from "node:fs/promises";import{dirname,join}from"node:path";import{createHash,randomUUID}from"node:crypto";
const path=process.env.LANGVAULT_AUDIT_LOG||join(process.cwd(),"data","audit.log.jsonl");
export async function audit(event){
  const requestHash=createHash("sha256").update(JSON.stringify(event.request??{})).digest("hex");
  const row={eventId:randomUUID(),at:new Date().toISOString(),actor:event.actor,agentId:event.agentId,policyRevision:event.policyRevision??null,requestHash,outcome:event.outcome,reason:event.reason??null,scope:"demo-local"};
  try{await mkdir(dirname(path),{recursive:true});await appendFile(path,JSON.stringify(row)+"\n",{mode:0o600});}catch{/* demo audit must not break UI; failure surfaced via health in future */}
  return row;
}
