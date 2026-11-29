import { Link as RouterLink } from "react-router-dom";
import {
  Card,
  CardActionArea,
  CardContent,
  Typography,
} from "@mui/material";
import type { SectionType } from "@dataconnect/generated";
import { getSectionTypeLabel } from "../../../shared/utils/sectionTypeLabels";
import { useSectionNavigationIntent } from "../../../shared/navigation/useSectionNavigationIntent";

export interface SectionListCardSection {
  id: string;
  name: string;
  type: SectionType;
  description?: string | null;
}

export interface SectionListCardProps {
  section: SectionListCardSection;
  onSelect: (sectionId: string) => void;
  href?: string;
}

export default function SectionListCard({ section, onSelect, href }: SectionListCardProps) {
  const sectionNavigationIntent = useSectionNavigationIntent();
  const description = section.description?.trim() || "No description.";

  return (
    <Card variant="outlined" sx={{ height: "100%" }}>
      <CardActionArea
        {...(href ? sectionNavigationIntent : {})}
        {...(href ? {component:RouterLink,to:href} : {onClick: () => onSelect(section.id)})}
        sx={{ height: "100%", textAlign: "left" }}
      >
        <CardContent>
          <Typography variant="overline" color="text.secondary">
            {getSectionTypeLabel(section.type)}
          </Typography>
          <Typography variant="subtitle1" fontWeight={600} component="h2">
            {section.name}
          </Typography>
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{
              mt: 1,
              display: "-webkit-box",
              WebkitLineClamp: 3,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {description}
          </Typography>
        </CardContent>
      </CardActionArea>
    </Card>
  );
}
