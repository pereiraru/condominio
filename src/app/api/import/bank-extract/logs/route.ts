import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { serializeBankImportLog } from '@/lib/bankImportLog';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const logs = await prisma.bankImportLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return NextResponse.json(logs.map(serializeBankImportLog));
  } catch (error) {
    console.error('[BankImportLogs]', error);
    return NextResponse.json(
      { error: 'Erro ao carregar logs de importação' },
      { status: 500 }
    );
  }
}
