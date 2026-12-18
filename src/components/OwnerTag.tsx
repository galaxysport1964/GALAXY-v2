import React from 'react';

interface OwnerTagProps {
  ownerId: 'ADMIN_1' | 'ADMIN_2' | 'SHARED' | 'LEGACY_UNALLOCATED' | string;
}

export const OwnerTag: React.FC<OwnerTagProps> = ({ ownerId }) => {
  if (ownerId === 'ADMIN_1') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold tracking-tight text-indigo-800 whitespace-nowrap shrink-0">
        <span>A1</span>
        <span aria-hidden="true">·</span>
        <span>ADMIN 1</span>
      </span>
    );
  }
  if (ownerId === 'ADMIN_2') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold tracking-tight text-amber-900 whitespace-nowrap shrink-0">
        <span>A2</span>
        <span aria-hidden="true">·</span>
        <span>ADMIN 2</span>
      </span>
    );
  }
  if (ownerId === 'SHARED') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold tracking-tight text-slate-700 whitespace-nowrap shrink-0">
        <span>SHARED</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold tracking-tight text-rose-800 whitespace-nowrap shrink-0">
      <span>LEGACY</span>
    </span>
  );
};
