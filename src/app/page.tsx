import Image from "next/image";
import Link from "next/link";
import { BRAND } from "@/config/brand";
import { LogoMark, ThemeToggle } from "@/components/brand";

const modules = [
  { icon: "🏗️", title: "Projects", body: "Budget, progress and site logs for every fire-safety contract." },
  { icon: "📦", title: "Inventory", body: "Warehouse, transit and site stock — every move posted as a ledger entry." },
  { icon: "🚚", title: "Dispatches", body: "Issue material to sites with delivery confirmation via WhatsApp." },
  { icon: "🧾", title: "Procurement", body: "Purchase orders, GRNs and vendor bills in one place." },
  { icon: "🔧", title: "Service", body: "AMC and breakdown tickets tracked from raise to close." },
  { icon: "📍", title: "Site Tracking", body: "Live map of all active sites with status at a glance." },
  { icon: "📄", title: "Challans", body: "Delivery challans generated and linked to dispatches automatically." },
  { icon: "👥", title: "Team", body: "Staff, roles and permissions — from site engineer to CEO." },
];

const pillars = [
  {
    n: "01",
    title: "The site is the desk",
    body: "Engineers log work, raise material requests and confirm deliveries from a phone on the floor.",
    img: "/landing/whatsapp.png",
    alt: "Site engineer using phone on Mumbai high-rise floor",
  },
  {
    n: "02",
    title: "Every item has a place",
    body: "Warehouse, transit and each floor store tracked as stock movements — issue, return, transfer, adjust.",
    img: "/landing/warehouse.png",
    alt: "Organised warehouse of fire extinguishers and hydrant fittings",
  },
  {
    n: "03",
    title: "One control room",
    body: "Projects, sites and service tickets roll up into one view — budget, progress and what needs action today.",
    img: "/landing/map.png",
    alt: "Aerial of western Mumbai high-rises under construction at dusk",
  },
];

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-paper-100 text-ink-900">
      {/* ── Nav ── */}
      <header className="sticky top-0 z-30 border-b border-paper-200 bg-paper-50/90 backdrop-blur-sm">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-2.5 min-w-0">
            <LogoMark />
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold leading-tight">{BRAND.name}</div>
              <div className="text-[11px] text-ink-400 leading-tight hidden sm:block">{BRAND.tagline}</div>
            </div>
          </Link>
          <div className="flex items-center gap-2 shrink-0">
            <ThemeToggle />
            <Link href="/login" className="btn-ghost text-[12.5px] py-1.5 px-3 hidden sm:inline-flex">
              Sign in
            </Link>
            <Link href="/app" className="btn-primary text-[12.5px] py-1.5 px-3.5">
              Control room →
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* ── Hero ── */}
        <section className="relative min-h-[580px] sm:min-h-[680px] lg:min-h-[760px] flex items-end overflow-hidden border-b border-paper-200">
          <Image
            src="/landing/hero.png"
            alt="Fire-hose reels, hydrant valves and sprinkler pipe on Mumbai high-rise"
            fill
            preload
            sizes="100vw"
            className="object-cover object-center"
          />
          {/* gradient overlay — dark at bottom, lighter at top */}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0c0a08]/90 via-[#0c0a08]/40 to-[#0c0a08]/10" />

          <div className="relative z-10 w-full mx-auto max-w-6xl px-4 sm:px-6 pb-14 sm:pb-20 lg:pb-24 pt-24">
            <div className="max-w-2xl text-[#fcfaf6]">
              <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#fcfaf6]/55 mb-4">
                <span className="w-6 h-px bg-[#fcfaf6]/40" />
                {BRAND.company}
              </div>
              <h1 className="font-serif text-[38px] sm:text-[56px] lg:text-[64px] leading-[1.06] tracking-tight">
                Fire-safety operations — from warehouse to tower.
              </h1>
              <p className="mt-5 text-[15px] sm:text-[16.5px] leading-relaxed text-[#fcfaf6]/70 max-w-xl">
                Projects, sites, inventory, procurement and service on one record.
                Every stock move is a ledger entry. Every exception has a name against it.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/login"
                  className="btn bg-[#fcfaf6] text-[#161412] hover:bg-[#e8e0d2] py-2.5 px-6 text-[14px] font-medium"
                >
                  Open control room
                </Link>
                <Link
                  href="/login"
                  className="btn border border-[#fcfaf6]/25 text-[#fcfaf6] hover:bg-[#fcfaf6]/10 py-2.5 px-5 text-[14px]"
                >
                  Demo: admin / admin
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* ── Stats bar ── */}
        <section className="border-b border-paper-200 bg-paper-50">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 grid grid-cols-2 lg:grid-cols-4 divide-x divide-paper-200">
            {[
              { label: "Modules", value: "14+" },
              { label: "Roles", value: "12" },
              { label: "Stock locations", value: "Warehouse · Transit · Site" },
              { label: "Audit trail", value: "Append-only" },
            ].map((s) => (
              <div key={s.label} className="px-5 sm:px-8 py-6 first:pl-0 last:pr-0">
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.13em] text-ink-400">{s.label}</div>
                <div className="mt-1 font-serif text-[22px] sm:text-[26px] text-ink-900 leading-tight">{s.value}</div>
              </div>
            ))}
          </div>
        </section>

        {/* ── Module grid ── */}
        <section className="mx-auto max-w-6xl px-4 sm:px-6 py-16 sm:py-20">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
            <div>
              <div className="kicker">What's inside</div>
              <h2 className="font-serif text-[26px] sm:text-[34px] leading-tight mt-2">
                Every function the team needs, one login.
              </h2>
            </div>
            <Link href="/app" className="btn-primary py-2 px-4 text-[13px] shrink-0 w-fit">
              Open app →
            </Link>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-px bg-paper-200 border border-paper-200">
            {modules.map((m) => (
              <div key={m.title} className="bg-paper-50 p-5 sm:p-6 hover:bg-paper-100 transition-colors">
                <div className="text-[28px] mb-3">{m.icon}</div>
                <h3 className="font-semibold text-[14px] text-ink-900 mb-1">{m.title}</h3>
                <p className="text-[12.5px] leading-relaxed text-ink-500">{m.body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* ── Pillars ── */}
        <section className="border-t border-paper-200 bg-paper-50">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-16 sm:py-20">
            <div className="kicker">How it runs</div>
            <h2 className="font-serif text-[26px] sm:text-[34px] leading-tight mt-2 max-w-lg">
              One record. Every place stock can be. A person behind every exception.
            </h2>
            <div className="mt-10 grid md:grid-cols-3 gap-px bg-paper-200 border border-paper-200">
              {pillars.map((p) => (
                <article key={p.n} className="bg-paper-50 group">
                  <div className="relative aspect-[4/3] overflow-hidden bg-paper-200">
                    <Image
                      src={p.img}
                      alt={p.alt}
                      fill
                      sizes="(max-width: 768px) 100vw, 33vw"
                      className="object-cover transition-transform duration-700 group-hover:scale-[1.04]"
                    />
                  </div>
                  <div className="p-6">
                    <div className="text-[10.5px] font-semibold tracking-[0.15em] text-ink-400">{p.n}</div>
                    <h3 className="mt-3 font-serif text-[21px] leading-snug">{p.title}</h3>
                    <p className="mt-2 text-[13px] leading-relaxed text-ink-600">{p.body}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ── Full-bleed quote / CTA image ── */}
        <section className="relative min-h-[320px] sm:min-h-[420px] border-y border-paper-200 overflow-hidden">
          <Image
            src="/landing/login.png"
            alt=""
            aria-hidden
            fill
            sizes="100vw"
            className="object-cover object-[center_40%]"
          />
          <div className="absolute inset-0 bg-[#0e0c0a]/65" />
          <div className="relative mx-auto max-w-6xl px-4 sm:px-6 py-16 sm:py-24 flex items-center min-h-[320px] sm:min-h-[420px]">
            <div className="max-w-2xl text-[#fcfaf6]">
              <div className="text-[11px] font-semibold uppercase tracking-[0.15em] text-[#fcfaf6]/50 mb-4">
                On the ground
              </div>
              <blockquote className="font-serif text-[24px] sm:text-[36px] lg:text-[42px] leading-[1.15]">
                "Material leaves the store. The record follows it to the landing valve."
              </blockquote>
              <p className="mt-5 text-[14.5px] leading-relaxed text-[#fcfaf6]/65 max-w-lg">
                Hydrant fittings, hose reels and sprinkler pipe tracked wherever they actually sit —
                warehouse, transit, and the floor store on site.
              </p>
            </div>
          </div>
        </section>

        {/* ── CTA footer band ── */}
        <section className="bg-[#141210] text-[#fcfaf6]">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-14 sm:py-16 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
            <div className="max-w-lg">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.15em] opacity-45 mb-3">
                Built for DIPL
              </div>
              <h2 className="font-serif text-[26px] sm:text-[34px] leading-tight">
                The operating picture before a job overruns.
              </h2>
              <p className="mt-3 text-[14px] leading-relaxed text-[#fcfaf6]/60">
                Projects, sites, stock movements, service tickets and an append-only audit trail —
                with role-based access for every person on the job.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3 shrink-0">
              <Link
                href="/login"
                className="btn bg-[#fcfaf6] text-[#141210] hover:bg-[#e8e0d2] py-2.5 px-6 text-[14px] font-medium w-fit"
              >
                Open the control room
              </Link>
              <Link
                href="/login"
                className="btn border border-[#fcfaf6]/20 text-[#fcfaf6]/80 hover:text-[#fcfaf6] hover:border-[#fcfaf6]/40 py-2.5 px-5 text-[14px] w-fit"
              >
                Sign in
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* ── Footer ── */}
      <footer className="border-t border-paper-200 bg-paper-50">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-400">
          <span>{BRAND.company} · Goregaon (E) · Mumbai</span>
          <span className="text-ink-300">{BRAND.full}</span>
        </div>
      </footer>
    </div>
  );
}
