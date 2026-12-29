import { Card, CardHead, CardTitle } from '@/components/ui/Card';
import { Checkbox } from '@/components/ui/Field';
import { setBackgroundMotion, useBackgroundMotion } from '@/lib/backgroundMotion';

/** How the app looks in this browser; nothing here is saved on the server. */
export function AppearanceCard() {
  const moves = useBackgroundMotion();
  return (
    <Card>
      <CardHead>
        <CardTitle>Appearance</CardTitle>
      </CardHead>
      <div className="px-4 pb-2">
        <Checkbox
          label="Moving background"
          checked={moves}
          onChange={(e) => setBackgroundMotion(e.target.checked)}
        />
      </div>
    </Card>
  );
}
