import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { isSea } from "node:sea";

export async function advisorCommand(args:string[]):Promise<number> {
  const [cmd,format,...rest]=args;
  if(rest.length || (format && format!=="--json") || (cmd!=="status" && cmd!=="test")) {
    process.stderr.write("Usage: atomic-agent advisor status|test [--json]\n");
    return 2;
  }
  if(cmd==="test") {
    const report=await (await import("../tools/fusion/operation-test.js")).testRecovery();
    const proof=await (await import("../tools/fusion/procedure-self-test.js")).testEvidence(report.workingDir);
    const {writeFileSync}=await import("node:fs");
    const {join}=await import("node:path");
    writeFileSync(join(report.workingDir,"evidence-214.json"),JSON.stringify(proof,null,2),{flag:"wx"});
    process.stdout.write(JSON.stringify({...report,evidence:proof},null,2)+"\n");
    return proof.passed && report.passed && report.negativePassed?0:1;
  }
  const hash=createHash("sha256");
  if(isSea()) for await(const b of createReadStream(process.execPath)) hash.update(b);
  process.stdout.write(JSON.stringify({advisorVersion:"2.14",build:"v214-evidence-1",terminalHeader:true,terminalConflictCheck:true,terminalJudgeGate:true,listingProof:true,terminalDigest:true,splitScope:true,operationAudit:true,shellTimeoutEvidence:true,separateVerdicts:true,utf8Bytes:true,readCoverage:true,evidenceInputs:true,reportFiles:true,actionLimitDefault:128,unittestCounts:true,outputRootCheck:true,deliveryBudget:1,aggregateTakeover:true,sessionProof:true,terminalMarkers:true,readArguments:true,sessionEvidence:true,procedureReview:true,requiredOutputs:true,workerLegs:true,usageEvents:true,judgeExecutionEvidence:true,
    sha256:isSea()?hash.digest("hex"):null,protectedTrigger:"task.files: <operationId>/operation.lock + operation.log, result.json, exit_code.txt",
    timeoutRecovery:"read-only snapshot",maxRecoveryRetries:1,writeTools:false,
    judgeHistory:true,attemptMetrics:true,protectedTakeover:false},null,2)+"\n");
  return 0;
}
