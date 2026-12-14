import type { ReactNode } from "react";
import { Search } from "lucide-react";

interface Props {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}

export function SearchInput({ value, onChange, placeholder = "Cari..." }: Props) {
  return (
    <div className="relative w-full sm:w-72">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
      />
    </div>
  );
}

export function PageHeader({
  title,
  description,
  children,
  dense = false,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  dense?: boolean;
}) {
  return (
    <div className={dense ? "mb-2 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between" : "flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-5"}>
      <div className="min-w-0">
        <h1 className={dense ? "text-base font-semibold text-slate-900" : "text-xl font-semibold text-slate-900"}>{title}</h1>
        {description && <p className={dense ? "truncate text-xs text-slate-500" : "text-sm text-slate-500 mt-1"}>{description}</p>}
      </div>
      {children && <div className="flex items-center gap-2 flex-wrap">{children}</div>}
    </div>
  );
}


