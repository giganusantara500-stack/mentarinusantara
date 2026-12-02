// Rekening tujuan deposit perusahaan. Tiket baru memakai entri ini.
// Kode unik transfer dan persetujuan tiket tidak diubah oleh penggantian rekening.
export const DEPOSIT_ACCOUNTS = [
  { bank: "BRI", accountNumber: "055901001164561", holder: "Giga Mentari Nusantara" },
] as const;

export type DepositBank = (typeof DEPOSIT_ACCOUNTS)[number]["bank"];
