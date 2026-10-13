import { PurchaseOrderDocument } from "@/components/procurement/purchase-order-document";

export default async function PurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PurchaseOrderDocument orderId={id} />;
}
