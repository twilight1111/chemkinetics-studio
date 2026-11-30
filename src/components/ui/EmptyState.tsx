import { Empty } from 'antd';
import type { ReactNode } from 'react';
import { FlaskIcon } from 'lucide-animated';

export default function EmptyState({ description }: { description: ReactNode }) {
  return (
    <Empty
      image={
        <div className="ck-empty-icon">
          <FlaskIcon size={26} />
        </div>
      }
      description={description}
    />
  );
}
