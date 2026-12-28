<script>
// The Rancher Prime diamond, in the color of the text around it. Inline because
// icon-gem is not in the runtime icon font.
export default {
  name: 'PrimeGem',

  props: {
    size: { type: Number, required: true },
    strokeWidth: { type: Number, default: 1.8 }
  }
};
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    :width="size"
    :height="size"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linejoin="round"
    aria-hidden="true">
    <path d="M6 3h12l4 6-10 13L2 9Z" />
    <path d="M11 3 8 9l4 13 4-13-3-6" />
    <path d="M2 9h20" />
  </svg>
</template>
