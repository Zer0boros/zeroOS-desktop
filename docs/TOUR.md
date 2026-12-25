# A visual tour of zeroOS

[Back to zeroOS](../README.md) · [Installation](INSTALL.md) · [Model guide](MODELS.md) · [Manual](MANUAL.md) · [Known issues](../KNOWN_ISSUES.md)

These screenshots use the v0.1 desktop interface (build 224) with sample accounts, model states, conversations and hardware readings. They illustrate how the controls work. See [testing notes](TESTING.md) for measured results.

[System overview](#system-overview) · [Memory](#memory) · [Model library](#model-library) · [Models](#models) · [Model Tester](#model-tester) · [Chat](#chat) · [Projects](#projects) · [Imagine](#imagine) · [ZER0 Coding](#zer0-coding) · [Permissions](#permissions) · [Users & Access](#users-and-access)

## System overview

**How busy is your Mac?**

Open System → Overview to compare ten minutes of CPU and GPU activity, temperatures, memory use and power draw. Watts cover the whole Mac, including other apps.

[![Six graphs of activity, system power, temperature and memory](images/tour/system.png)](images/tour/system.png)

## Memory

**Is there room for another model?**

Under System, open Memory. Compare available memory with the reserve and swap limits. The panel on the right explains whether zeroOS will let another model load.

[![RAM Police showing 11.2 GB of headroom, swap use and the current loading decision](images/tour/ram.png)](images/tour/ram.png)

## Model library

**Approve the models you trust**

In Models, scroll to Local model library and choose a folder. Check the format and memory fit, then select Approve next to a supported model. Here, FLUX.2 Klein is still waiting for approval.

[![Local models with an Approve button next to FLUX.2 Klein](images/tour/library.png)](images/tour/library.png)

## Models

**Load Vision or Imagine when you need it**

Check Model roles to see what’s already in memory. Choose Load next to Vision to work with pictures, or Image Generation to create one. Available memory can limit which models run together.

[![Model roles showing Chat loaded and separate Load buttons for Vision and Image Generation](images/tour/models.png)](images/tour/models.png)

## Model Tester

**Choose a different model for each job**

Use Default models to choose Chat, Coding, Vision and Imagine separately. To compare coding models, check two in Model Tester and choose Start tests. They run one at a time.

[![Model selectors and checkboxes for comparing coding models](images/tour/defaults.png)](images/tour/defaults.png)

## Chat

**Start with a real constraint**

Tell Chat what you have to work with. In this example, four hours of morning sun and two window boxes turn a broad gardening question into a planting plan.

[![Sample conversation about growing greens and herbs on a balcony](images/tour/chat.png)](images/tour/chat.png)

## Projects

**Keep related conversations together**

Create a project, give it a short description and start a chat inside it. Open Balcony garden to find the planting plan again. Project files and project memory are unavailable in v0.1.

[![Three sample projects and the chat linked to Balcony garden](images/tour/projects.png)](images/tour/projects.png)

## Imagine

**Choose the shape of an image**

Open Imagine and choose + → Image settings. A square works for a plant label, while a wide image fits a banner. The available sizes depend on the selected model and your Mac.

[![Z-Image Turbo size menu with square, landscape, portrait and wallpaper choices](images/tour/imagine.png)](images/tour/imagine.png)

## ZER0 Coding

**Review the change before applying it**

Compare the original file on the left with the suggested edit on the right. The green lines add herbs for balconies with four hours of sun. The second file shows a proposed test.

[![ZER0 review panels showing a TypeScript change and its proposed test](images/tour/coding.png)](images/tour/coding.png)

## Permissions

**See which files a project can access**

Open Permissions to inspect a project’s approved folder and files. Use Revoke to withdraw that grant. Network access here describes the project’s default policy. Your Mac’s internet connection is separate.

[![A sample project grant with allowed files, a Revoke button and default access rules](images/tour/permissions.png)](images/tour/permissions.png)

## Users and access

**Share your Mac’s AI without sharing chats**

Invite someone, review their request and select their name to manage access. In this example, Alex can use Imagine but has no BioVault access. The admin view keeps private conversations and files out of sight.

[![People list and controls for Alex’s roles, invitations, Imagine and BioVault](images/tour/users.png)](images/tour/users.png)

[Back to zeroOS](../README.md) · [Read the FAQ](FAQ.md)
