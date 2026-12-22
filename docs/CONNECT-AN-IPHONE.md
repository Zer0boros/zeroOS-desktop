# Connect an iPhone to zeroOS

Set up iPhone access once on the Mac that runs zeroOS. Then invite each person from **Users & Access**. The iPhone app uses the Mac’s private connection to reach its zeroOS account.

## Set up iPhone access on the Mac

1. If zeroOS is running, shut it down. In the Mac app, click **Start** and wait for **Ready to open**. From the **zeroOS** menu in the Mac menu bar, choose **Open without starting**. This opens the browser with zeroOS off so you can change Network settings. Sign in as the Mac administrator for zeroOS and open **Network → Your iPhone**.
2. Use **Open Tailscale sign-up** to create an account just for the zeroOS phone network. Return to zeroOS and click **I've done this**. If you use **Other computers (browser)**, keep its network separate.
3. Click **Open the Keys page**. Under **Settings → Keys** in Tailscale, choose **Generate access token…** and set it to expire after one day. Paste the token beginning with `tskey-api-` into **Setup key**. [Tailscale Keys](https://login.tailscale.com/admin/settings/keys).
4. Copy **Tailnet ID** from **General settings** in the same Tailscale account into **Network ID**. Press **Connect iPhone access** and approve the prompt in the zeroOS Mac app. The setup key field clears when you press Connect. Read the result under **Your iPhone** to check whether setup succeeded. [Tailscale General settings](https://login.tailscale.com/admin/settings/general).
5. When zeroOS shows **Done**, quit and reopen the zeroOS Mac app. Click **Start** and look for **Ready for iPhones** in Network. You can now revoke the temporary setup token on Tailscale’s **Keys** page.

### If setup stopped partway through

Read the message under **Your iPhone**. If the Mac did not confirm the change, paste the setup token again and approve the next Connect attempt in the Mac app. If the message says the network ID belongs to a different account, copy **Tailnet ID** from the account that issued the token.

If setup reports one unsaved step, choose **Finish**. If it offers **Start again**, use it with zeroOS off and approve on the Mac. zeroOS moves the unfinished files aside on this Mac. You only need to enter a setup key when you use **Connect iPhone access**.

If zeroOS lists items from the earlier setup, remove the named devices under [Machines](https://console.tailscale.com/admin/machines), revoke the named server key under [Keys](https://console.tailscale.com/admin/settings/keys), and revoke the named invite client under [Trust credentials](https://console.tailscale.com/admin/settings/trust-credentials). Check only the items it names. If the entire network was used only for zeroOS, you can instead delete that network in [General settings](https://console.tailscale.com/admin/settings/general) and make a new one.

Quit and reopen the zeroOS app. When zeroOS shows **Off**, go back to **Network → Your iPhone** and press **Connect iPhone access** with a setup key and network ID for the network you want to use. If zeroOS finds more items from an earlier setup, follow the list and try Connect again.

## Connect the iPhone

1. In **Users & Access** on the Mac, choose **Invite to phone app**, enter the person’s name, and choose **Create invitation**. For an existing account, select the person and choose **Add iPhone** under **Devices**, then choose **Create iPhone invitation**. Their existing chats and permissions follow their account.
2. On the iPhone, open the zeroOS app. Scan the invitation QR code inside the app, or paste the invitation and enter its passphrase. Share the QR code or invitation only with the intended person.
3. On the Mac, open **Users & Access → Requests**. Check the code on the iPhone’s screen and approve the request.

If **Ready for iPhones** is missing, open **Network → Your iPhone** for the step that needs attention. Keep zeroOS running on the Mac while the iPhone is using it.

## Chat works but Library or Imagine is missing

If **both** are missing, check **Personal tools** in **Network** on the Mac. Changing this setting affects all eligible accounts and requires zeroOS to be off. Review the effect before enabling it, then start zeroOS again and reopen the phone app.

If **only Imagine** is missing, check that the person has **Imagine** permission in **Users & Access** and that an available image model is selected under **Settings → Models → Default models → Imagine**. A Chat model alone cannot generate pictures. Keep the existing pairing while checking these settings.
