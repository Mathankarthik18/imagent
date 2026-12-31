import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import "./index.css";
import { ApiError } from "./lib/api";
import { AppStateProvider } from "./lib/state";
import { Compare } from "./pages/Compare";
import { Dashboard } from "./pages/Dashboard";
import { ExperimentDetail } from "./pages/ExperimentDetail";
import { IssueDetail } from "./pages/IssueDetail";
import { Issues } from "./pages/Issues";
import { LegacyRedirect, ProjectScope } from "./lib/project";
import { Blueprint } from "./pages/Blueprint";
import { ProjectSettings } from "./pages/ProjectSettings";
import { Projects } from "./pages/Projects";
import { EvalDataset, EvalResultPage, Evals } from "./pages/Evals";
import { Experiments } from "./pages/Experiments";
import { NewExperimentPage } from "./pages/NewExperimentPage";
import { ThreadDetail } from "./pages/ThreadDetail";
import { TraceDetail } from "./pages/TraceDetail";
import { Traces } from "./pages/Traces";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      placeholderData: (prev: unknown) => prev,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AppStateProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Projects />} />
              <Route path="p/:projectId" element={<ProjectScope />}>
                <Route index element={<Dashboard />} />
                <Route path="traces" element={<Traces />} />
                <Route path="traces/:traceId" element={<TraceDetail />} />
                {/* Threads live under Traces (By thread); old links still land there. */}
                <Route path="threads" element={<Navigate to="../traces" replace />} />
                <Route path="threads/:threadId" element={<ThreadDetail />} />
                <Route path="blueprint" element={<Blueprint />} />
                <Route path="compare" element={<Compare />} />
                <Route path="issues" element={<Issues />} />
                <Route path="issues/:issueId" element={<IssueDetail />} />
                <Route path="evals" element={<Evals />} />
                <Route path="evals/results/:resultId" element={<EvalResultPage />} />
                <Route path="evals/datasets/:datasetId" element={<EvalDataset />} />
                <Route path="experiments" element={<Experiments />} />
                <Route path="experiments/new" element={<NewExperimentPage />} />
                <Route path="experiments/:experimentId" element={<ExperimentDetail />} />
                <Route path="settings" element={<ProjectSettings />} />
              </Route>
              {/* Links from before projects (/traces/…) open in the last-used project. */}
              <Route path="*" element={<LegacyRedirect />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AppStateProvider>
    </QueryClientProvider>
  </StrictMode>,
);
