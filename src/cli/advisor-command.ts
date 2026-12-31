import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { isSea } from "node:sea";

export async function advisorCommand(args:string[]):Promise<number> {
  const [cmd,format,...rest]=args;
  if(cmd==="evidence")return (await import("./advisor-evidence.js")).evidenceCommand(args.slice(1));
  if(cmd==="publications" || cmd==="reconcile-publication") {
    const {getConfig}=await import("../config/index.js");
    const {PublicationJournal}=await import("../tools/fusion/publication-journal.js");
    const journal=new PublicationJournal(getConfig().paths.stateDir);
    if(cmd==="publications" && format==="--json" && !rest.length) {
      process.stdout.write(JSON.stringify(journal.outstanding())+"\n");
      return 0;
    }
    if(cmd==="reconcile-publication" && format && rest.length===1 && rest[0]==="--json") {
      const artifact=journal.reconcile(process.cwd(),format);
      process.stdout.write(JSON.stringify({artifact,taskApproved:false,replayed:false})+"\n");
      return artifact==="held" || artifact==="active" ? 1 : 0;
    }
    return 2;
  }
  if(cmd==="operations" || cmd==="recover" || cmd==="resolve") {
    const {getConfig}=await import("../config/index.js");
    const {OperationJournal}=await import("../tools/operation-journal.js");
    const journal=new OperationJournal(getConfig().paths.stateDir);
    let result:unknown;
    if(cmd==="operations" && format==="--json" && !rest.length)result=journal.outstanding();
    else if(format && /^[a-f0-9]{64}$/.test(format) && cmd==="recover" && rest.join(" ")==="--json")
      result=journal.inspect(format);
    else if(format && /^[a-f0-9]{64}$/.test(format) && cmd==="resolve" && rest.length===2 && rest[1]==="--verified"){
      if(!journal.resolve(format,rest[0]!))return 2;
      result={resolved:format};
    } else return 2;
    process.stdout.write(JSON.stringify(result)+"\n");
    return 0;
  }
  // Local parser only. No path argument, generation, replay, trace, or tool call.
  if(cmd==="receipt" && format==="--json" && !rest.length){
    const chunks:Buffer[]=[];
    let size=0;
    for await(const part of process.stdin){
      const chunk=Buffer.from(part);
      size+=chunk.length;
      if(size>524288)return 2;
      chunks.push(chunk);
    }
    const {terminalFacts}=await import("../tools/fusion/receipt-parser.js");
    const text=Buffer.concat(chunks).toString("utf8");
    process.stdout.write(JSON.stringify(terminalFacts(text))+"\n");
    return 0;
  }
  if(rest.length || (format && format!=="--json") || (cmd!=="status" && cmd!=="test")) {
    process.stderr.write("Usage: atomic-agent advisor status|test [--json] or advisor evidence <command>, advisor receipt|operations|publications --json, reconcile-publication <output> --json, recover <id> --json, resolve <id> <state> --verified\n");
    return 2;
  }
  if(cmd==="test") {
    const report=await (await import("../tools/fusion/operation-test.js")).testRecovery();
    const evidence=await (await import("../tools/fusion/procedure-self-test.js")).testEvidence(report.workingDir);
    const scheduling=await (await import("../tools/fusion/global-workers-self-test.js")).testWorkerGate();
    const control=await (await import("../tools/fusion/control-self-test.js")).testControl();
    const {withReserve}=await import("../tools/fusion/side-standby.js");
    const simulated:string[]=[];
    const route={providerId:"chatgpt-sub-2",model:"gpt-demo",pricing:undefined,active:()=>true,notify:()=>{}};
    for (const role of ["judge","advisor"] as const) {
      const ask=withReserve(async call=>{
        simulated.push(role+"/"+call.providerId);
        if(call.providerId==="claude-cli")throw Error("HTTP 429");
        return {content:"ok"};
      },route,role,"offline",()=>{});
      await ask({providerId:"claude-cli",signal:new AbortController().signal,maxOutputTokens:100,prompt:"test"});
    }
    const review= (await import("../tools/fusion/review-self-test.js")).testReview(report.workingDir);
    const judgeGap=await (await import("../tools/fusion/judge-gap-self-test.js")).testJudgeGap(report.workingDir);
    const recovery228=await (await import("../tools/fusion/review-smoke.js")).testEvidenceRecovery(report.workingDir);
    const proof={...evidence,scheduling,control,simulated,review,judgeGap,recovery228,passed:recovery228.passed && judgeGap.passed && review.passed && simulated.join(",")==="judge/claude-cli,judge/chatgpt-sub-2,advisor/claude-cli,advisor/chatgpt-sub-2" && evidence.passed && scheduling.passed && control.passed};
    const {writeFileSync}=await import("node:fs");
    const {join}=await import("node:path");
    writeFileSync(join(report.workingDir,"evidence-227.json"),JSON.stringify(proof,null,2),{flag:"wx"});
    writeFileSync(join(report.workingDir,"evidence-228.json"),JSON.stringify(proof,null,2),{flag:"wx"});
    process.stdout.write(JSON.stringify({...report,fixtureVersion:report.version,version:"2.29",evidence:proof},null,2)+"\n");
    return proof.passed && report.passed && report.negativePassed?0:1;
  }
  const hash=createHash("sha256");
  if(isSea()) for await(const b of createReadStream(process.execPath)) hash.update(b);
  process.stdout.write(JSON.stringify({advisorVersion:"2.29",build:"v229-rc-op4",workerRetirement:true,delegationReceipts:true,desktopOutcomes:true,directOnly:true,automaticReadJudge:true,reviewContext:true,voteConsistency:true,ocpProfile:true,measuredFailures:true,pythonContract:true,solidEvidence:true,batchEvidence:true,technicalCosts:true,traceReceipts:true,evidencePlans:1,independentReview:true,durableAttempts:true,stagedBatchReply:true,workerStructuredRetry:true,publicationJournal:true,stagedResults:true,numericCorrection:true,compactResultJudge:true,technicalResults:true,structuredRecovery:true,compactResultWorker:true,resultProof:true,autoRequiredReads:true,structuredJudge:true,toolReconciliation:true,roleUsage:true,requiredReads:true,judgeRawVerdict:true,judgeGapCheck:true,reviewContract:true,reviewSummary:true,planTextCheck:true,shellOmissions:true,sideReserve:true,noRetryMarker:true,fusionControls:true,quotaFallback:true,localWorkerLimit:1,receiptGate:true,contractListings:true,taskVerdicts:true,waveScheduling:true,globalWorkers:true,peakWorkers:true,fanoutWall:true,shellArgvUtf8:true,shellSondaEvidence:true,receiptGrammar:3,receiptHeaderProof:true,multipleDiagnostics:true,receiptDiagnostics:true,terminalHeader:true,terminalConflictCheck:true,terminalJudgeGate:true,listingProof:true,listingPrerequisites:true,listingCheck:true,terminalDigest:true,splitScope:true,operationAudit:true,shellTimeoutEvidence:true,separateVerdicts:true,utf8Bytes:true,readCoverage:true,evidenceInputs:true,reportFiles:true,actionLimitDefault:128,unittestCounts:true,outputRootCheck:true,deliveryBudget:1,aggregateTakeover:true,sessionProof:true,terminalMarkers:true,readArguments:true,sessionEvidence:true,procedureReview:true,requiredOutputs:true,workerLegs:true,usageEvents:true,judgeExecutionEvidence:true,
    sha256:isSea()?hash.digest("hex"):null,protectedTrigger:"task.files: <operationId>/operation.lock + operation.log, result.json, exit_code.txt",
    timeoutRecovery:"read-only snapshot",maxRecoveryRetries:1,writeTools:false,
    judgeHistory:true,attemptMetrics:true,protectedTakeover:false},null,2)+"\n");
  return 0;
}
