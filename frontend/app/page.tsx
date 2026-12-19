import SimpleEditor from "@/components/SimpleEditor";
import HomeLink from "@/components/HomeLink";

export default function Home() {
  return (
    <main className="mx-auto min-h-screen max-w-[1440px] px-4 pb-8 pt-3 sm:px-6 lg:px-8">
      <a href="#main-content" className="home-skip">Skip to content</a>
      <header className="mb-4 flex h-[48px] items-center justify-between border-b border-white/[0.08]">
        <HomeLink className="flex items-center gap-2.5 text-[#ededec]">
          <span className="size-2 rounded-full bg-[#ededec]" aria-hidden="true" />
          <span className="text-[14px] font-medium tracking-[-0.02em]">Cutmark</span>
        </HomeLink>
        <div className="flex items-center gap-4 text-[12px] text-[#9a9a95]">
          <span className="hidden sm:inline">Local browser video editor</span>
          <a
            href="https://github.com/KrishTday/Cutmark"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center rounded border border-white/[0.1] px-2.5 py-1 text-[11.5px] text-[#ededec] transition-colors hover:border-white/[0.24] hover:bg-white/[0.04]"
          >
            Source <span aria-hidden="true" className="ml-1">↗</span>
          </a>
        </div>
      </header>

      <div id="main-content" tabIndex={-1}>
        <SimpleEditor />
      </div>

      <footer className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-3.5 text-[11px] text-[#666662]">
        <span>Cutmark · Runs locally in your browser</span>
        <nav aria-label="Legal" className="flex gap-4">
          <a className="transition-colors hover:text-[#ededec]" href="/privacy/index.html">Privacy</a>
          <a className="transition-colors hover:text-[#ededec]" href="/terms/index.html">Terms</a>
        </nav>
      </footer>
    </main>
  );
}
