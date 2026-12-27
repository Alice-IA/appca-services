import { ScanPortal } from "@/components/scan/scan-portal";

export default async function ScanShortBranchPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <ScanPortal branchSlug={slug} />;
}
