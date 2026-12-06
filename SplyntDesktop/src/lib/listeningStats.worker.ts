import { buildStatsReport, type StatsRequest } from "./listeningStats";

self.onmessage = ({ data }: MessageEvent<StatsRequest>) => {
  self.postMessage(buildStatsReport(data));
};
