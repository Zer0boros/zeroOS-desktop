import {
  inspectReleasedSelfFixCandidate, ownerSelfFixRoot, prepareReleasedSelfFixCandidate,
  selfFixFailure, verifiedSelfFixPackage,
} from "../server/selfFixCandidate.ts";

const [operation, packagePath, packageSha, keyHelperIdentity, candidate, ...extra] = process.argv.slice(2);
const prepare = operation === "prepare";
const inspect = operation === "inspect";
if (!packagePath || !packageSha || !keyHelperIdentity || (!prepare && !inspect) || !!candidate !== inspect || extra.length) {
  console.error("Choose a signed zeroOS release package with its recorded fingerprints. Inspect also requires the candidate ID.");
  process.exitCode = 2;
} else {
  try {
    const verified = await verifiedSelfFixPackage(packagePath, packageSha, keyHelperIdentity);
    const root = await ownerSelfFixRoot(prepare);
    const report = prepare
      ? await prepareReleasedSelfFixCandidate(root, verified)
      : await inspectReleasedSelfFixCandidate(root, candidate, verified);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(selfFixFailure(error));
    process.exitCode = 1;
  }
}
