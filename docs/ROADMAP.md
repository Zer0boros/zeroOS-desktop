# zeroOS v0.1 · Build 223 plans

These are development targets. [Build 222](../KNOWN_ISSUES.md) is the private test baseline. We plan to release build 223 as v0.1 when its installer and source are ready. Each proposed improvement needs an end-to-end test before we can call it fixed.

## Before distributing an installer

Use the same privacy rules for the source and the installed payload. Keep internal papers and development caches out of both. Inspect the final disk image, check the third-party notices and test a fresh installation from the exact file offered for download. See [installer status](INSTALL.md#the-installer).

## Bring your own image model

Pick a local file or folder. Imagine should show which engine can open it, which components it needs, what resolutions it supports and what will fit in available memory. A community fine-tune should work without waiting for its name to appear in a zeroOS release.

- Keep the verified mflux packages available. Identify compatible variants by their actual tensor layout, precision, text encoder, tokenizer and decoder. Remember the exact files approved locally and detect subsequent changes.
- Evaluate [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) alongside [mflux](https://github.com/mflux-community/mflux), starting with Stable Diffusion 1.5 and SDXL. Test Safetensors and GGUF separately. Start with data-only formats. Keep model downloads and executable model code out of the import path. Give a specific reason when an engine, component or format is missing.
- Check available memory at the requested resolution, including other loaded models. Offer a smaller compatible size where possible. Avoid a fixed ceiling based on the development Mac.
- Test a previously unseen community model offline, render an image, restart, render again and check that changing a required file invalidates the prior approval. Test incomplete, incompatible and over-budget inputs as well.
- Work toward per-model size choices and edits that save a new image while preserving the original. Keep future clients able to discover the server’s available options.

We compiled a second engine with Metal support. In a controlled disk-image comparison the engine added about 23 MB compressed. That is an estimate for one component. The size of the final v0.1 installer remains unmeasured. Compilation alone does not demonstrate image generation. Larger Klein packages, additional engines and image editing are still experimental. Users supply their own image weights. The target installer size is under 2 GB before user-supplied models.

## Other priorities

The sidebar will show **Admin** alone when the Mac has confirmed administrator access. Sign-in and access warnings will still appear when needed.

| Area | Change to test | Evidence needed |
| --- | --- | --- |
| Coding | Keep explanation-only questions out of the file workflow. | All five tested models answer without a folder. Explicit edits still require the correct project and permission. |
| Context and Recall | Check which earlier replies and sources actually reach the answer. | Equivalent wordings cite the same evidence. Unrelated chats and history opt-outs stay excluded. |
| First launch | Simplify ZER0 setup after local administrator unlock. | Test a clean install, saved pairing, ordinary restart and revoked access separately. |
| Memory | Coordinate Chat, Vision and Imagine when memory is tight. | Measure peak usage and recovery on different machines without interrupting active work. |
| Documents | Improve slide-title selection, duplicate-name feedback and PDF spacing. | Reopen the exported files and compare visible titles, units, numbers and charts. |
| Installer | Measure each phase, avoid repeated reads of unchanged files and retain integrity checks. | Compare equivalent signed installs and time both apps through first use. Verify refusal and recovery on an isolated target. |
| Remaining coverage | Check removable storage, Vision switching, client recovery and failed browser saves. | Record each result independently and keep historical evidence gaps visible. |

We will report desktop and mobile results separately. The iPhone app is outside this source release.
