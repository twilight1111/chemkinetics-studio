// Deep ECharts internals exercised by the residual-axis regression test
// (src/components/charts/residualAxis.test.ts). These lib/*.js paths ship no
// type declarations; the test drives them as runtime objects via explicit
// casts, so a shorthand ambient module is sufficient and honest.
declare module 'echarts/lib/scale/Interval.js';
declare module 'echarts/lib/coord/axisNiceTicks.js';