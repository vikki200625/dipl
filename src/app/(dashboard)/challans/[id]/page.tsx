import { ChallanDocument } from "@/components/challans/challan-document";

export default async function ChallanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ChallanDocument challanId={id} />;
}
