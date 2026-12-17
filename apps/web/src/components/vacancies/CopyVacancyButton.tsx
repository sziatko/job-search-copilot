import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { IconCopy } from '@/components/icons';
import { Button } from '@/components/ui/Button';
import { Tip } from '@/components/ui/Tip';

interface CopyVacancyButtonProps {
  id: number;
  company: string;
  title: string;
  applyUrl: string;
  disabled?: boolean;
}

/** An icon button with a "Copied" bubble. The payload is several lines, so it keeps the
 * id and URL. */
export function CopyVacancyButton({
  id,
  company,
  title,
  applyUrl,
  disabled,
}: CopyVacancyButtonProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;

    const timeout = setTimeout(() => {
      setCopied(false);
    }, 1500);

    return () => clearTimeout(timeout);
  }, [copied]);

  const handleCopy = async () => {
    const text = `[Job Search Copilot]
ID: ${id}
Company: ${company}
Title: ${title}
URL: ${applyUrl}`;

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      toast.error('Could not copy the vacancy');
    }
  };

  return (
    <Button
      variant="icon"
      aria-label={`Copy ${title} at ${company}`}
      disabled={disabled}
      onClick={handleCopy}
    >
      <IconCopy />
      <Tip role="status" show={copied}>
        {copied ? 'Copied' : 'Copy'}
      </Tip>
    </Button>
  );
}
