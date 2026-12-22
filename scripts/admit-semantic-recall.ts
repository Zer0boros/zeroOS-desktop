// Explicit engineering action; never imported by normal Recall. Development and qualification route only (gate D3).
if (process.argv.slice(2).join(" ") !== "--approve-installed-recall-model") {
  throw new Error("Review the installed pinned Recall model files, stop zeroOS, then pass --approve-installed-recall-model to write owner approval.");
}
// Install order (69120): select the release's bound workspace first, exactly as the server entry does (index.ts:1), so an
// installed Identity release writes its approval into the selected workspace and never resolves a default.
await import("../server/qualificationStartup.js");
// Gate D2: a mapped release carries its Recall model pinned in signed source and never uses an approval file.
const { mappedReleaseFolder } = await import("../server/mlxRuntime.js");
if (mappedReleaseFolder() !== undefined) {
  throw new Error("This release carries its built-in Recall model; no approval is written or used.");
}
const { admitExecutionAssets, semanticApprovalPath } = await import("../server/semanticExecution.js");
const { semanticModelPath } = await import("../server/semanticRecall.js");
const executionIdentity = await admitExecutionAssets(semanticModelPath());
console.log(JSON.stringify({ approval: semanticApprovalPath(), executionIdentity }, null, 2));
