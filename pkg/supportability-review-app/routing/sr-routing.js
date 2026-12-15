import Dashboard from '../pages/DashboardPage.vue';
import LogDownloads from '../pages/LogDownloadsPage.vue';
import ClusterSummary from '../pages/ClusterSummaryPage.vue';
import HealthEngine from '../pages/HealthEnginePage.vue';
import Liz from '../pages/LizPage.vue';
import { SUPPORTABILITY_REVIEW_PRODUCT_NAME, BLANK_CLUSTER, SR_APP_PAGES } from '../config/types';

// These are every page the product has: the Review Bundles pages are gone,
// list and create and the bundle detail alike, and the Engine runs the
// collections and shows each run's findings on its own page.
const routes = [
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/dashboard`,
    component: Dashboard,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER,
      pkg: SUPPORTABILITY_REVIEW_PRODUCT_NAME
    }
  },
  // must come before the generic ":resource" routes below
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-${SR_APP_PAGES.CLUSTER_SUMMARY}`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/${SR_APP_PAGES.CLUSTER_SUMMARY}`,
    component: ClusterSummary,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER,
      pkg: SUPPORTABILITY_REVIEW_PRODUCT_NAME
    }
  },
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-${SR_APP_PAGES.HEALTH_ENGINE}`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/${SR_APP_PAGES.HEALTH_ENGINE}`,
    component: HealthEngine,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER,
      pkg: SUPPORTABILITY_REVIEW_PRODUCT_NAME
    }
  },
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-${SR_APP_PAGES.LOG_DOWNLOADS}`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/${SR_APP_PAGES.LOG_DOWNLOADS}`,
    component: LogDownloads,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER,
      pkg: SUPPORTABILITY_REVIEW_PRODUCT_NAME
    }
  },
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-${SR_APP_PAGES.LIZ}`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/${SR_APP_PAGES.LIZ}`,
    component: Liz,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER,
      pkg: SUPPORTABILITY_REVIEW_PRODUCT_NAME
    }
  }
];

export default routes;
