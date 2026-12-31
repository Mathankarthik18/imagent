import { useQuery } from "@tanstack/react-query";

const bundle = (html: string) => html.match(/assets\/index-[^"]+\.js/)?.[0] ?? "";
const mine = typeof document === "undefined" ? "" : bundle(document.documentElement.innerHTML);

/** True once the server has a newer page than the one this tab is running: an open tab keeps the old one until it reloads. */
export function useOutdated(): boolean {
  const q = useQuery({
    queryKey: ["ui-version"], enabled: !!mine, refetchInterval: 30_000, refetchOnWindowFocus: "always", staleTime: 0, retry: false,
    queryFn: async () => { const r = await fetch("/", { cache: "no-store" }); return r.ok ? bundle(await r.text()) : ""; },
  });
  return !!q.data && q.data !== mine;
}
