# Connect another device

[Manual](MANUAL.md) · [FAQ](FAQ.md) · [Security and privacy](SECURITY-PRIVACY.md)

| Where do you want to work? | What you need |
| --- | --- |
| On the Mac running zeroOS | Nothing extra. [Start locally](MANUAL.md). |
| In Chrome or Edge on another Mac or Windows PC | The optional **Other computers (browser)** setup below. |
| In the native iPhone app | A separately distributed client. The public v0.1 download does **not** include it. Skip phone setup unless you already have the client. |

Remote requests still run on the host Mac. Keep it awake and running. Tailscale provides private connectivity and uses an external coordination service. zeroOS also requires its own approval. Never post setup keys, invite links, QR codes or pairing codes in an issue.

## Another computer

These steps follow the build 224 interface. End-to-end access on every client platform has not been verified. Use a network you administer. If someone else manages its DNS or it already serves `home.arpa`, consult that administrator first.

### On the host Mac

1. Install [Tailscale](https://tailscale.com/download) and sign in. Confirm that local Chat works before changing any network settings.
2. Finish active work and shut down zeroOS. Use the Mac app’s **Open without starting** command to open the controls with AI off. Sign in as administrator if asked.
3. Open **Network → Other computers (browser)** and choose **Set up**. Once setup succeeds, start zeroOS and wait for **READY**. Return to **Network**.
4. Use **Copy the address** beside **Address to enter**. On the Tailscale DNS page add a **Custom** nameserver using that address. Enable **Restrict to domain** and enter `home.arpa`. Leave unrelated DNS entries alone. See [Tailscale’s guide to restricted nameservers](https://tailscale.com/docs/reference/dns-in-tailscale).
5. Review any HTTPS prompt with the network administrator. Choose **Save certificate** in zeroOS. Keep the displayed thumbprint available for comparison.

### On the second computer

1. Connect Tailscale to the same private network. Keep **Use Tailscale DNS settings** on.
2. Transfer only the certificate saved by your own Mac. Verify its thumbprint against the host before trusting it. Trusting a root certificate can affect other sites. Use only devices you control. If you cannot verify the certificate, stop.
3. On Windows, follow the on-screen **Current User** certificate instructions. On a Mac use Keychain Access and review the trust settings. Remove the trust when you retire this setup. Never bypass a browser certificate warning.
4. On the host, open **Users & Access** and invite the intended person. Open the invitation on the second computer. Approve the expected request under **Requests** on the host.
5. In Chrome or Edge, open `https://zeroos.home.arpa`. Check that the intended account opens, then send a short test message. The host’s **Working** DNS status confirms a lookup only. A reply verifies the full path.

## iPhone access for existing testers

This is a separate route. Do not set up browser DNS just to connect the native client.

1. Use a **dedicated, unused Tailscale network** for the phone setup. Check Machines, Trust credentials and Keys before starting. If you see unfamiliar devices, rules or credentials, stop. Build 224 can reject an existing customized policy even when no machines remain. Keep shared networks intact.
2. With zeroOS off, choose **Open without starting → Network → Your iPhone**. Follow the guided setup. When prompted, use a temporary one-day API access token and the Tailnet ID from the dedicated account. Enter them only in the local setup screen. [Tailscale explains the permissions of API access tokens](https://tailscale.com/docs/reference/tailscale-api).
3. Choose **Connect iPhone access** and approve the Mac prompt. Follow the prompt to reopen zeroOS and press **Start**. Check for **Ready for iPhones** in Network. Revoke the temporary setup token in Tailscale after the attempt, even if setup failed. Keep the invitation client and connected server.
4. From **Users & Access**, create an invitation. In the iPhone app choose **Add a server**, scan the QR code and tap **Join**. Approve only the matching request on the Mac. Complete the phone sign-in and send a short test on Wi-Fi.

An iPhone Chat retry worked after unloading an idle image model on the host. Repeat invitations and reconnect remain unverified for this preview.

## If it fails

| Symptom | First check |
| --- | --- |
| The other computer cannot find the site | Check both Tailscale connections, the restricted DNS address and whether zeroOS is running. A local `127.0.0.1` address points back to whichever computer opens it. |
| The browser warns about trust | Stop. Check the hostname and compare the certificate with the one saved from your Mac. |
| The site opens but access is pending | Check **Users & Access → Requests** on the host. Verify the intended device before approving. |
| The phone connects but Chat fails | Try Chat on the host and check model availability and memory before changing the network. |
| Permissions says **Network access blocked** | That is the project action policy. Use **Network** to check device connectivity. |
