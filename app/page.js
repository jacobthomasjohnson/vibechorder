export default function Home() {
  return (
    <div className="ui-page min-h-screen">
      <div className="mx-auto max-w-5xl px-6 py-10">
        <header className="flex items-center justify-between gap-6">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">VIBECHORDER</h1>
            <p className="ui-muted mt-1 text-sm">
              Generate unique song compositions in seconds
            </p>
          </div>
          <a
            href="https://github.com/jacobthomasjohnson"
            className="ui-muted text-sm hover:opacity-100 opacity-90 transition-opacity"
            target="_blank"
            rel="noreferrer"
          >
            Built for your OpenAI key
          </a>
        </header>

        <div className="ui-card mt-8 rounded-2xl p-8">
          {/* Client app */}
          <ComposerApp />
        </div>

        <footer className="ui-muted mt-8 text-sm">
          Artist name only serves as an inspiration. The app prompts for fully original output.
        </footer>
      </div>
    </div>
  );
}

import ComposerApp from "./ui/ComposerApp";
