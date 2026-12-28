import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { isSea } from "node:sea";

export async function advisorCommand(args:string[]):Promise<number> {
  const [cmd,format,...rest]=args;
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
    process.stderr.write("Usage: atomic-agent advisor status|test [--json] or advisor receipt --json\n");
    return 2;
  }
  if(cmd==="test") {
    const report=await (await import("../tools/fusion/operation-test.js")).testRecovery();
    const evidence=await (await import("../tools/fusion/procedure-self-test.js")).testEvidence(report.workingDir);
    const scheduling=await (await import("../tools/fusion/global-workers-self-test.js")).testWorkerGate();
    const control=await (await import("../tools/fusion/control-self-test.js")).testControl();
    const proof={...evidence,scheduling,control,passed:evidence.passed && scheduling.passed && control.passed};
    const {writeFileSync}=await import("node:fs");
    const {join}=await import("node:path");
    writeFileSync(join(report.workingDir,"evidence-222.json"),JSON.stringify(proof,null,2),{flag:"wx"});
    process.stdout.write(JSON.stringify({...report,evidence:proof},null,2)+"\n");
    return proof.passed && report.passed && report.negativePassed?0:1;
  }
  const hash=createHash("sha256");
  if(isSea()) for await(const b of createReadStream(process.execPath)) hash.update(b);
  process.stdout.write(JSON.stringify({advisorVersion:"2.22",build:"v222-controls-1",fusionControls:true,quotaFallback:true,localWorkerLimit:1,receiptGate:true,contractListings:true,taskVerdicts:true,waveScheduling:true,globalWorkers:true,peakWorkers:true,fanoutWall:true,shellArgvUtf8:true,shellSondaEvidence:true,receiptGrammar:3,receiptHeaderProof:true,multipleDiagnostics:true,receiptDiagnostics:true,terminalHeader:true,terminalConflictCheck:true,terminalJudgeGate:true,listingProof:true,listingPrerequisites:true,listingCheck:true,terminalDigest:true,splitScope:true,operationAudit:true,shellTimeoutEvidence:true,separateVerdicts:true,utf8Bytes:true,readCoverage:true,evidenceInputs:true,reportFiles:true,actionLimitDefault:128,unittestCounts:true,outputRootCheck:true,deliveryBudget:1,aggregateTakeover:true,sessionProof:true,terminalMarkers:true,readArguments:true,sessionEvidence:true,procedureReview:true,requiredOutputs:true,workerLegs:true,usageEvents:true,judgeExecutionEvidence:true,
    sha256:isSea()?hash.digest("hex"):null,protectedTrigger:"task.files: <operationId>/operation.lock + operation.log, result.json, exit_code.txt",
    timeoutRecovery:"read-only snapshot",maxRecoveryRetries:1,writeTools:false,
    judgeHistory:true,attemptMetrics:true,protectedTakeover:false},null,2)+"\n");
  return 0;
}
