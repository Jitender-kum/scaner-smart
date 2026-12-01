import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-[#0f172a] px-4 text-center text-slate-100">
      <h2 className="text-xl font-bold">Page Not Found</h2>
      <p className="mt-2 text-xs text-slate-400">
        Return to RTO Guard to continue scanning.
      </p>
      <Link
        href="/"
        className="mt-4 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950"
      >
        Back to Scanner
      </Link>
    </div>
  );
}
