import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import {
  analyzeBankExtract,
  buildCommitPayloadFromPreview,
  commitBankExtract,
} from '@/lib/bankImportService';

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const mode = request.nextUrl.searchParams.get('mode');
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    if (!file || file.size === 0) {
      return NextResponse.json({ error: 'No file uploaded', success: false }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const preview = await analyzeBankExtract(buffer, file.name);

    if (mode === 'preview') {
      return NextResponse.json(preview);
    }

    const payload = buildCommitPayloadFromPreview(preview);
    const commitResult = await commitBankExtract(payload);
    return NextResponse.json(commitResult);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Falha ao processar extrato';
    const isClientError =
      error instanceof Error &&
      (message.includes('Formato') ||
        message.includes('vazio') ||
        message.includes('Nenhum movimento') ||
        message.includes('folhas'));

    if (!isClientError) {
      console.error('[BankImport]', error);
    }

    return NextResponse.json(
      { error: message, success: false },
      { status: isClientError ? 400 : 500 }
    );
  }
}
