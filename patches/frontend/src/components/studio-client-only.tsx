"use client";

import dynamic from "next/dynamic";

const StudioWorkspace = dynamic(
  () => import("@/components/studio-workspace").then((module) => module.StudioWorkspace),
  {
    ssr: false,
    loading: () => (
      <main className="flex min-h-screen items-center justify-center bg-[#09090d] text-sm text-zinc-400">
        Preparing the studio interface…
      </main>
    ),
  },
);

export function StudioClientOnly() {
  return <StudioWorkspace />;
}
