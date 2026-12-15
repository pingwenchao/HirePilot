import Link from "next/link";

export default function NotFoundPage() {
  return (
    <div className="mx-auto max-w-lg py-16">
      <div className="space-y-4 rounded-2xl border border-black/[0.08] bg-white p-8 text-center shadow-sm dark:border-white/[0.1] dark:bg-[#161617]">
        <div className="text-[12px] font-semibold uppercase tracking-wider text-[#0071E3] dark:text-[#2997FF]">
          404
        </div>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7]">
          Page not found
        </h1>
        <p className="text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
          The requested screening batch, invite, or route does not exist or has moved.
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-flex h-9 items-center rounded-full bg-[#1D1D1F] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-black/85 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
          >
            Back to Screening
          </Link>
        </div>
      </div>
    </div>
  );
}
