import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { analyzeBankExtract } from '@/lib/bankImportService';
import { recordBankImportLog } from '@/lib/bankImportLog';

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  let uploadedFileName = 'ficheiro-desconhecido';

  try {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    if (file?.name) {
      uploadedFileName = file.name;
    }

    if (!file || file.size === 0) {
      await recordBankImportLog({
        fileName: uploadedFileName,
        phase: 'preview',
        status: 'error',
        actorName: session.user.name,
        actorEmail: session.user.email,
        errorCount: 1,
        errors: ['Nenhum ficheiro selecionado.'],
        summaryMessage: 'Falha na leitura do extrato: Nenhum ficheiro selecionado.',
      });

      return NextResponse.json(
        { error: 'Nenhum ficheiro selecionado.', success: false },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const preview = await analyzeBankExtract(buffer, file.name);

    if (preview.parseErrors.length > 0) {
      await recordBankImportLog({
        fileName: preview.fileName,
        format: preview.format,
        phase: 'preview',
        status: 'partial',
        actorName: session.user.name,
        actorEmail: session.user.email,
        totalRows: preview.summary.totalRows,
        duplicateCount: preview.summary.duplicateCount,
        errorCount: preview.parseErrors.length,
        errors: preview.parseErrors,
        warnings: preview.fileWarnings.map((w) => w.message),
        summaryMessage: 'Pré-análise concluída com erros de leitura em algumas linhas.',
      });
    }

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

    await recordBankImportLog({
      fileName: uploadedFileName,
      phase: 'preview',
      status: 'error',
      actorName: session.user.name,
      actorEmail: session.user.email,
      errorCount: 1,
      errors: [message],
      summaryMessage: `Falha na leitura do extrato: ${message}`,
    });

    return NextResponse.json(
      { error: message, success: false },
      { status: isClientError ? 400 : 500 }
    );
  }
}
