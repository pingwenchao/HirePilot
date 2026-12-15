import React from "react";

export function BrandLogo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`block shrink-0 ${className}`}
      aria-hidden="true"
    >
      <rect
        width="32"
        height="32"
        rx="7"
        className="fill-[#09090B] dark:fill-[#FAFAFA]"
      />
      <rect
        x="8.5"
        y="8"
        width="3"
        height="16"
        rx="1"
        className="fill-white dark:fill-[#09090B]"
      />
      <rect
        x="20.5"
        y="8"
        width="3"
        height="16"
        rx="1"
        className="fill-white dark:fill-[#09090B]"
      />
      <path
        d="M11.5 18.2L20.5 12.2V15.4L11.5 21.4V18.2Z"
        className="fill-white dark:fill-[#09090B]"
      />
      <circle
        cx="16"
        cy="9.75"
        r="1.45"
        className="fill-white dark:fill-[#09090B]"
      />
    </svg>
  );
}
