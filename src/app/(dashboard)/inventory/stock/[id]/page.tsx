import StockDetailView from "@/components/inventory/stock-detail-modal";

export default async function StockDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StockDetailView stockId={id} />;
}
