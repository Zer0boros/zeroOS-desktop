# ZER0 Coding

[zeroOS desktop](../README.md) · [Known issues](../KNOWN_ISSUES.md) · [Next release](ROADMAP.md)

ZER0 connects to zeroOS on the same Mac. **Chat** opens your general conversations. **Coding** keeps a separate conversation list and can work in a folder you choose. Quitting ZER0 leaves zeroOS running.

## Start with a question

Choose a Coding model and ask “What does the length property of a JavaScript array return?” A question should work without selecting a folder. If ZER0 asks to create files unexpectedly, decline and switch models. [Two checks exposed this problem with Qwen2-VL 2B](../KNOWN_ISSUES.md#seven-failed-checks).

## Try an edit

1. Select an empty test project. Check the folder path before granting access.
2. Ask for a small page with a heading. Inspect the proposed files and the checks that ran.
3. With **Review first**, compare the changes before you apply them. Decline anything outside your request.
4. Reopen the file to verify the result. Review any proposed Undo before applying it, especially if you have made later edits.

**Approve for me** affects all eligible Coding projects. Leave **Review first** selected if you want to inspect each change.

## Reconnect

Start zeroOS and finish administrator sign-in. Use **Reconnect** in ZER0 if needed. The saved pairing and a test draft survived normal restart testing. First use after a fresh installation can still require a separate comparison and approval. Clearing the client removes local pairing information, so avoid using it as routine troubleshooting.
