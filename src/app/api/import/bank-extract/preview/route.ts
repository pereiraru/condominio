import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { analyzeBankExtract } from '@/lib/bankImportService';

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    if (!file || file.size === 0) {
      return NextResponse.json(
        { error: 'Nenhum ficheiro selecionado.', success: false },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const preview = await analyzeBankExtract(buffer, file.name);
    return NextResponse.json(preview);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Falha ao analisar o extrato';
    const isClientError =
      error instanceof Error &&
      (message.includes('Formato') ||
        message.includes('vazio') ||
        message.includes('Nenhum movimento') ||
        message.includes('folhas'));

    if (!isClientError) {
      console.error('[BankImportPreview]', error);
    }

    return NextResponse.json(
      { error: message, success: false },
      { status: isClientError ? 400 : 500 }
    );
  }
}
