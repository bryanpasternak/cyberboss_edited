<script setup lang="ts">
const paths = {
  menu: 'M3 8h18 M3 16h13',
  moon: 'M20.7 14.6A9 9 0 0 1 9.4 3.3a9 9 0 1 0 11.3 11.3Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 1v2 M12 21v2 M1 12h2 M21 12h2 M4 4l1.5 1.5 M18.5 18.5 20 20 M4 20l1.5-1.5 M18.5 5.5 20 4',
  send: 'M12 20V4 M4.5 11.5 12 4l7.5 7.5',
  down: 'M12 4v16 M5 13l7 7 7-7',
  back: 'M20 12H4 M11 5l-7 7 7 7',
  close: 'M6 6l12 12 M6 18 18 6',
  chat: 'M21.5 11.2c0 4.7-4.3 8.2-9.5 8.2q-1.5 0-3.1-.5l-6 1.9 1.7-5A7.6 7.6 0 0 1 2.5 11C2.5 6.5 6.8 3 12 3s9.5 3.5 9.5 8.2 M8 11h.1 M12 11h.1 M16 11h.1',
  diary: 'M12 6Q8 2.4 2 4.5v14Q8 16.5 12 20q4-3.5 10-1.5v-14Q16 2.4 12 6v14',
  thoughts: 'M8.3 15.5a5 5 0 1 1-1.5-9.7 5.7 5.7 0 0 1 10.6.1 5 5 0 0 1 .2 9.9 5.2 5.2 0 0 1-7.7 1.2 M6.8 19a1.3 1.3 0 1 1-2.6 0 1.3 1.3 0 0 1 2.6 0 M2 22h.1',
  album: 'M5 3.5h14a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3Z M3 19l6-7 5 5 3-3 4.5 5 M17.5 8.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  palette: 'M21.6 11.8c0 4.6-3.4 4.8-6.1 4.2-2.4-.5-3.6 1-2.3 3 1.2 2-.6 3-2.2 2.7a9.6 9.6 0 1 1 10.6-9.9Z M6.5 13h.2 M8.5 8.3h.2 M13.4 6.8h.2 M17.5 10h.2',
  sliders: 'M3 7h4 M11 7h10 M3 17h10 M17 17h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  check: 'M4 12l5 5L20 6',
  copy: 'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 2',
}
defineProps<{ name: keyof typeof paths }>()
</script>

<template>
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>
