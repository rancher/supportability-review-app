<script>
import dashboardText from '../../mixins/dashboard-text';
import { engineLocation, lizLocation, REGISTRATION_LOCATION } from '../../utils/dashboard-routes';

// The links of a dashboard item: ask Liz, register, and the finding on the Engine
// page. The parent lays them out with a class; .dv-btn-primary is styled by DashboardView.
export default {
  name: 'ItemActions',

  mixins: [dashboardText],

  props: {
    item: { type: Object, required: true }
  },

  methods: { engineLocation, lizLocation },

  REGISTRATION_LOCATION
};
</script>

<template>
  <div>
    <router-link v-if="item.lizPrompt" :to="lizLocation(item)" class="btn btn-sm dv-btn-primary dv-liz">
      {{ t('sr.dashboard.fixLiz') }}
    </router-link>
    <router-link v-if="item.toRegistration" :to="$options.REGISTRATION_LOCATION" class="btn btn-sm dv-btn-primary">
      {{ t('sr.dashboard.register') }}
    </router-link>
    <router-link v-if="item.fromReport" :to="engineLocation(item)" class="btn btn-sm role-secondary">
      {{ t('sr.dashboard.viewFinding') }}
    </router-link>
  </div>
</template>
