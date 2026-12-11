# Support Assistant - Rancher Extension

The **Support Assistant** extension helps proactively validate your Rancher managed kubernetes cluster configuration and environment to ensure it's production-ready and support-aligned.

It provides:

- **Best Practice Validation**: Verifies that your cluster design adheres to **SUSE-recommended architecture** for optimal supportability.
- **Support Matrix Compliance**: Checks whether your cluster meets all **SUSE supportability requirements** for reliable and successful operation.
- **CVE Awareness**: Alerts you to **known CVEs (Common Vulnerabilities and Exposures)** that may affect your cluster components.

---

## Installation Guide

Follow the steps below to install the Support Assistant extension inside Rancher UI:

### 1. Open Extensions Menu

- Navigate to the **bottom-left hamburger menu** in the Rancher UI.
- Click on **Extensions → Available / All Extensions**.
![Hamburger menu icon](./pkg/supportability-review-app/images/readme/hamburger-extension-icon.png)

### 2. Add the Extension to the Available Extensions List

#### Rancher Prime
- Click the **three dots** (⋮) on the extensions page.
- Select **Add Rancher Repositories**.
- Wait a few seconds while the repository syncs.
- You will now see the **Support Assistant** extension listed.
![Add extension menu](./pkg/supportability-review-app/images/readme/add-extension-repo.png)

#### Rancher Community
To view the Support Assistant extension in the Extensions list:
- Click the **three dots** (⋮) on the Extensions page.
- Select **Manage Repository**.
- Click the **Create** button.
- Choose **Git repository containing Helm chart or cluster template definitions**.
- Fill in the following details:
  - **Name**: `sr-app-repo` (optional)
  - **Repository URL**: `https://github.com/rancher/ui-plugin-charts`
  - **Branch**: `main`
- Click **Create**.
- Wait a few seconds for the repository to sync.
- The **Support Assistant** extension will now appear in the list.
![Add extension menu](./pkg/supportability-review-app/images/readme/add-repo-community.png)


### 3. Install the Extension

- Click on the **Support Assistant** entry.
- Click the `Install` button.

Once installed, a new **Cattleman icon** will appear in the side menu.

---

## Post-Installation Setup

### 4. Install the Supportability Review Operator

- Click the **Support Assistant icon** in the sidebar.
- Press the button: `Add Supportability Review Operator Repository`.
- Then click `Install Supportability Review Operator`.
![Dashboard view to add repo](./pkg/supportability-review-app/images/readme/dashboard-add-operator-repo.png)


During the installation process, you can configure the following components (We recommend keeping the default settings):
- **Images**: Repository details for collector and analyzer images.
- **Collector Configuration**: CPU, memory limits for the collector container.
- **Analyzer Configuration**: CPU, memory limits for the analyzer container.
- **App Frontend Configuration**: CPU, memory, and ephemeral storage limits for the App Frontend container.

  ![Collector configuration during install](./pkg/supportability-review-app/images/readme/collector-config.png)

---

##  Getting Started

### 5. Run the Health & Compliance Engine

- Click the `Get Started` button from the Dashboard, or open **Health & Compliance Engine** from the sidebar.
- Click `Run Check Now` to collect from the clusters and see the findings.
- Open `Settings` to choose which clusters to collect from, to run the check
  on a daily or weekly schedule even when nobody is logged in, and to set the
  advanced options: HTTP(S) proxies, node tolerations, the Sonobuoy namespace,
  privileged collection for SELinux enabled nodes, and data obfuscation.
- Each cluster collects its own data through Fleet; no Rancher token is created.
  If Fleet cannot be used in your setup, use the offline method described in
  [Alternative: Use Offline Supportability Review](#alternative-use-offline-supportability-review) below.


---

## View and Manage Checks

- While a check runs, the **Health & Compliance Engine** page shows its progress;
  the last five runs stay selectable in the `Scan` selector.
- Click the run's name to view a detailed visual report of your clusters.
![Review report visualization](./pkg/supportability-review-app/images/readme/review-visual-report.png)
- On the Engine page, `Download Bundle` saves the collected bundle file, which
  Prime customers are asked to attach to a support case; `Export JSON` saves the
  report.

###  IMPORTANT:
> The Support Assistant UI extension is limited to displaying a maximum of five failures or warnings and does not generate a downloadable PDF report. **Prime customers** can obtain the complete supportability review report by opening a Rancher support case and providing the generated review bundle.

You can also preview what a full report looks like by clicking the **[View Sample Report](https://suse.my.salesforce.com/sfc/p/#1i000000gLOd/a/Tr00000EFJwk/2gpLmKqcybjI6R_YjwtXwx4qNnKFsOSTmf8SNQvQLbQ)** link.

---

## Air-Gap Install
Pull and push required images into private registry.
```
$ export PRIVATE_REGISTRY=<hostname>:<port>

$ docker pull rancher/supportability-review:latest
$ docker pull rancher/supportability-review-internal:latest
$ docker pull rancher/supportability-review-operator:latest
$ docker pull rancher/supportability-review-app-frontend:latest
$ docker pull rancherlabs/swiss-army-knife:latest

$ docker tag rancher/supportability-review:latest ${PRIVATE_REGISTRY}/rancher/supportability-review:latest
$ docker tag rancher/supportability-review-internal:latest ${PRIVATE_REGISTRY}/rancher/supportability-review-internal:latest
$ docker tag rancher/supportability-review-operator:latest ${PRIVATE_REGISTRY}/rancher/supportability-review-operator:latest
$ docker tag rancher/supportability-review-app-frontend:latest ${PRIVATE_REGISTRY}/rancher/supportability-review-app-frontend:latest
$ docker tag rancherlabs/swiss-army-knife:latest ${PRIVATE_REGISTRY}/rancherlabs/swiss-army-knife:latest

$ docker push ${PRIVATE_REGISTRY}/rancher/supportability-review:latest
$ docker push ${PRIVATE_REGISTRY}/rancher/supportability-review-internal:latest
$ docker push ${PRIVATE_REGISTRY}/rancher/supportability-review-operator:latest
$ docker push ${PRIVATE_REGISTRY}/rancher/supportability-review-app-frontend:latest
$ docker push ${PRIVATE_REGISTRY}/rancherlabs/swiss-army-knife:latest
```

---

## Alternative: Use Offline Supportability Review

If the **UI extension** does not work or is unavailable in your setup, you can use the **offline Supportability Review method** instead.

Please follow the instructions provided here: [Supportability Review](https://github.com/rancherlabs/support-tools/tree/master/collection/rancher/v2.x/supportability-review)

---

## Feedback & Issues

If you encounter any bugs, installation issues, or have suggestions for improvement, please [open an issue](https://github.com/rancher/supportability-review-app/issues) in this repository.

For further assistance, including detailed results, remediations, or a full supportability review, feel free to contact us at:
 **ranchersupportnow@suse.com**

---
