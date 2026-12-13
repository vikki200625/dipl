import { TransferDocument } from "@/components/transfers/transfer-document";

export default async function TransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TransferDocument transferId={id} />;
}
