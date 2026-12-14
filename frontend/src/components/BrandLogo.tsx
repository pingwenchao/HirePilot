import React from "react";

export function BrandLogo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect
        width="32"
        height="32"
        rx="8"
        className="fill-[#1D1D1F] dark:fill-[#F5F5F7]"
      />
      <path
        d="M16 7.5L23.5 22.5L16 18.6L8.5 22.5L16 7.5Z"
        className="fill-white dark:fill-[#1D1D1F]"
      />
      <circle
        cx="16"
        cy="23.2"
        r="1.35"
        className="fill-white dark:fill-[#1D1D1F]"
      />
    </svg>
  );
}
