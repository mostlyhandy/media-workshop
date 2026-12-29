import type { StageProps } from './workspace';
import { Icon } from './Icon';

export function ProjectName({ project, update }: Pick<StageProps, 'project' | 'update'>) {
  return (
    <label className="name-editor" title={project.name}>
      <input
        className="project-name"
        aria-label="Project name"
        key={project.id + project.name}
        maxLength={200}
        defaultValue={project.name}
        onBlur={(event) => {
          const name = event.target.value.trim();
          event.target.value = name || project.name;
          if (name) update((value) => ({ ...value, name }));
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.currentTarget.value = project.name;
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
        }}
      />
      <Icon name="pencil" />
    </label>
  );
}
