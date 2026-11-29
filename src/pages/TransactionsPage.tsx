import { TransactionDetailPage } from "@/pages/ReportingPages";

export function TransactionsPage({ riwayat = false }: { riwayat?: boolean }) {
  return <TransactionDetailPage riwayat={riwayat} />;
}
