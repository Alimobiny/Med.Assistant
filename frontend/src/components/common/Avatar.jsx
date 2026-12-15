import { avatarColors } from '../../utils/constants.js';
import { initialsOf } from '../../utils/format.js';

export default function Avatar({ name, seed, size = 40, src }) {
  const [bg, fg] = avatarColors(seed ?? name);

  if (src) {
    return (
      <img
        src={src}
        alt={name || ''}
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          objectFit: 'cover',
          flexShrink: 0,
        }}
      />
    );
  }

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: bg,
        color: fg,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 700,
        fontSize: size * 0.35,
        flexShrink: 0,
      }}
    >
      {initialsOf(name)}
    </div>
  );
}
