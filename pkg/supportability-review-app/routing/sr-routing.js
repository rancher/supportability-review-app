import ListResource from '../pages/_resource/index.vue';
import CreateResource from '../pages/_resource/create.vue';
import ViewResource from '../pages/_resource/_id.vue';
import Dashboard from '../pages/DashboardPage.vue';
import LogDownloads from '../pages/LogDownloadsPage.vue';
import ClusterSummary from '../pages/ClusterSummaryPage.vue';
import HealthEngine from '../pages/HealthEnginePage.vue';
import { SUPPORTABILITY_REVIEW_PRODUCT_NAME, BLANK_CLUSTER, SR_APP_PAGES } from '../config/types';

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
  // the following routes cover the "resource page"
  // registering routes for list/edit/create views
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-resource`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/:resource`,
    component: ListResource,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER
    }
  },
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-resource-create`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/:resource/create`,
    component: CreateResource,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER
    }
  },
  {
    name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-resource-id`,
    path: `/${SUPPORTABILITY_REVIEW_PRODUCT_NAME}/c/:cluster/:resource/:id`,
    component: ViewResource,
    meta: {
      product: SUPPORTABILITY_REVIEW_PRODUCT_NAME,
      cluster: BLANK_CLUSTER
    }
  }
];

export default routes;
