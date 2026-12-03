import { Avatar, alpha } from "@mui/material";
import { avatarColor, initials } from "../utils/format";

export function UserAvatar({ name, size = 40 }: { name: string; size?: number }) {
  const color = avatarColor(name);
  return (
    <Avatar
      sx={{
        width: size,
        height: size,
        fontSize: size * 0.38,
        fontFamily: '"Oxanium", sans-serif',
        fontWeight: 700,
        color: "#fff",
        background: `linear-gradient(140deg, ${color} 0%, ${alpha(color, 0.55)} 100%)`,
        border: `2px solid ${alpha("#fff", 0.18)}`,
        boxShadow: `0 6px 18px -6px ${alpha(color, 0.8)}`,
      }}
    >
      {initials(name)}
    </Avatar>
  );
}
