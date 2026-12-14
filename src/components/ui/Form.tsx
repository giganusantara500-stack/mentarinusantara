import { forwardRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface FieldProps {
  label: string;
  children: ReactNode;
  hint?: string;
  className?: string;
  dense?: boolean;
}

export function Field({ label, children, hint, className, dense = false }: FieldProps) {
  return (
    <label className={cn("block", className)}>
      <span className={dense ? "mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500" : "block text-xs font-medium text-slate-600 mb-1.5"}>{label}</span>
      {children}
      {hint && <span className="block text-xs text-slate-400 mt-1">{hint}</span>}
    </label>
  );
}

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { compact?: boolean }>(function Input({ compact, className, ...props }, ref) {
  return (
    <input
      {...props}
      ref={ref}
      className={cn(
        compact
          ? "h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          : "w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition",
        className
      )}
    />
  );
});

export function Select({ compact, className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & { compact?: boolean }) {
  return (
    <select
      {...props}
      className={cn(
        compact
          ? "h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          : "w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition",
        className
      )}
    />
  );
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={cn(
        "w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition",
        props.className
      )}
    />
  );
}
